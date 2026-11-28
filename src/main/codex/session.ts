import type { PermissionResult } from '@anthropic-ai/claude-agent-sdk'
import { buildCodexInput } from '../../core/codexInput'
import { CodexNormalizer } from '../../core/codexMessages'
import { InputStream } from '../../core/inputStream'
import type { AgentEvent } from '../../core/sdkMessages'
import { CODEX_PERMISSION_MODES, DEFAULT_CODEX_PERMISSION, type Attachment } from '../../shared/types'
import type { CodexRpc } from './rpc'

/** 승인·질문을 사용자에게 올리는 쪽(AgentManager의 대기열). 결과는 Claude와 같은 PermissionResult로 받는다 */
export interface CodexPrompter {
  approval(tool: string, input: Record<string, unknown>, opts: { canAlways: boolean }): Promise<PermissionResult>
  question(input: Record<string, unknown>): Promise<PermissionResult>
}

export interface CodexSessionOptions {
  cwd: string
  /** 이전 thread id. 있으면 thread/resume, 실패하면 새로 시작 */
  resumeThreadId?: string
  /** 모델 id(없으면 서버 기본값) */
  model?: string
  /** 추론 강도(없으면 모델 기본값) */
  effort?: string
  /** CODEX_PERMISSION_MODES의 id */
  permission?: string
  /** 새 thread에 붙일 이름(에이전트 이름) */
  name?: string
}

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null

function permissionOf(id: string | undefined): (typeof CODEX_PERMISSION_MODES)[number] {
  return CODEX_PERMISSION_MODES.find((m) => m.id === id) ?? CODEX_PERMISSION_MODES.find((m) => m.id === DEFAULT_CODEX_PERMISSION)!
}

/** 턴마다 보내는 샌드박스 정책(SandboxPolicy). 작업 폴더는 cwd(thread의 cwd)가 기본 쓰기 가능 영역이다 */
function sandboxPolicyOf(mode: (typeof CODEX_PERMISSION_MODES)[number]): Obj {
  return mode.sandbox === 'read-only' ? { type: 'readOnly', networkAccess: false } : { type: 'workspaceWrite', writableRoots: [], networkAccess: false, excludeTmpdirEnvVar: false, excludeSlashTmp: false }
}

/** 질문 도구의 답(QuestionQueue 결과)을 Codex 응답(질문 id별 답 목록)으로 */
function answersFrom(result: PermissionResult, questions: Obj[]): Obj {
  const updated = result.behavior === 'allow' && isObj(result.updatedInput) ? result.updatedInput : undefined
  const answers = updated && isObj(updated.answers) ? updated.answers : {}
  const out: Record<string, { answers: string[] }> = {}
  for (const q of questions) {
    const text = String(q.question ?? '')
    const joined = typeof answers[text] === 'string' ? (answers[text] as string) : ''
    out[String(q.id)] = { answers: joined ? joined.split(', ').filter(Boolean) : [] }
  }
  return { answers: out }
}

/**
 * Codex app-server 연결 하나(에이전트 1개당 1개). Claude의 Query처럼 비동기로 이벤트를 내보내고(for await),
 * 턴 시작·중단·종료와 서버가 보내는 승인·질문 요청을 처리한다.
 */
export class CodexQuery implements AsyncIterable<AgentEvent> {
  readonly normalizer = new CodexNormalizer()
  private events = new InputStream<AgentEvent>()
  private turnId: string | undefined
  private threadId: string | undefined
  private interruptPending = false
  /** 항목 id -> 승인 카드에 보일 요약(item/started에서 기록) */
  private summaries = new Map<string, string>()
  private model: string | undefined
  private effort: string | undefined
  private permission: string | undefined
  /** 앱이 닫은 것이라 종료 이벤트를 만들지 않는다 */
  private closing = false

  constructor(
    private rpc: CodexRpc,
    private opts: CodexSessionOptions,
    private prompter: CodexPrompter
  ) {
    this.model = opts.model || undefined
    this.effort = opts.effort || undefined
    this.permission = opts.permission
    rpc.onNotification((method, params) => this.onNotification(method, params))
    rpc.onRequest((method, params) => this.onServerRequest(method, params))
    rpc.onClose(() => this.events.end())
  }

  [Symbol.asyncIterator](): AsyncIterator<AgentEvent> {
    return this.events[Symbol.asyncIterator]()
  }

  get pid(): number | undefined {
    return this.rpc.pid
  }

  /** start()가 끝나면(thread가 열리면) 이행. 그 전에 보낸 턴은 이것을 기다렸다 보낸다 */
  private ready: Promise<void> | undefined

  /** initialize 후 thread를 열고(이전 thread가 있으면 이어서) init 이벤트를 낸다. 실패하면 예외 */
  start(version: string): Promise<void> {
    this.ready = this.open(version)
    return this.ready
  }

  private async open(version: string): Promise<void> {
    await this.rpc.initialize(version)
    const mode = permissionOf(this.permission)
    const base = { cwd: this.opts.cwd, approvalPolicy: mode.approval, sandbox: mode.sandbox, ...(this.model ? { model: this.model } : {}) }
    let res: { thread?: { id?: string }; model?: string } | undefined
    if (this.opts.resumeThreadId) {
      try {
        res = await this.rpc.request('thread/resume', { threadId: this.opts.resumeThreadId, ...base })
      } catch {
        res = undefined // 기록이 없으면(첫 턴 전에 끝난 thread 등) 새 thread로 시작한다
      }
    }
    const fresh = !res
    res ??= await this.rpc.request('thread/start', base)
    const id = res?.thread?.id
    if (!id) throw new Error('Codex thread를 시작하지 못했습니다.')
    this.threadId = id
    this.normalizer.mainThreadId = id
    if (fresh && this.opts.name) void this.rpc.request('thread/name/set', { threadId: id, name: this.opts.name }).catch(() => undefined)
    this.events.push({ kind: 'init', sessionId: id, model: typeof res?.model === 'string' ? res.model : undefined })
  }

  /** 사용자 메시지를 새 턴으로 보낸다. 결과는 이벤트로 온다 */
  startTurn(text: string, attachments: Attachment[]): void {
    if (!this.ready) throw new Error('Codex가 아직 시작되지 않았습니다.')
    this.turnId = undefined
    this.interruptPending = false
    // 보내는 시점의 설정으로 고정한다(thread가 열리기를 기다리는 동안 바뀌어도 이 턴에는 영향 없음)
    const mode = permissionOf(this.permission)
    const { model, effort } = this
    void this.ready
      .then(() =>
        this.rpc.request<{ turn?: { id?: string } }>('turn/start', {
          threadId: this.threadId,
          input: buildCodexInput(text, attachments),
          approvalPolicy: mode.approval,
          sandboxPolicy: sandboxPolicyOf(mode),
          ...(model ? { model } : {}),
          ...(effort ? { effort } : {})
        })
      )
      .then((r) => {
        this.turnId ??= r.turn?.id
        if (this.interruptPending) void this.interrupt()
      })
      .catch((e: Error) => {
        // 턴을 시작하지 못했다: 실패 결과로 끝내 상태가 멈추지 않게 한다
        this.events.push({ kind: 'result', ok: false, text: e.message })
      })
  }

  async interrupt(): Promise<void> {
    if (!this.threadId) return
    if (!this.turnId) {
      this.interruptPending = true // turn/start 응답이 오면 바로 중단한다
      return
    }
    await this.rpc.request('turn/interrupt', { threadId: this.threadId, turnId: this.turnId })
  }

  /** 다음 턴부터 적용된다 */
  async setModel(model?: string): Promise<void> {
    this.model = model || undefined
  }

  async setEffort(effort?: string): Promise<void> {
    this.effort = effort || undefined
  }

  async setPermissionMode(mode: string): Promise<void> {
    this.permission = mode
  }

  /** 컨텍스트 사용률은 thread/tokenUsage/updated 알림으로 이미 이벤트로 낸다 */
  async getContextUsage(): Promise<{ percentage?: number }> {
    return {}
  }

  close(): void {
    this.closing = true
    this.events.end()
    this.rpc.close()
  }

  private onNotification(method: string, params: unknown): void {
    if (this.closing) return
    if (method === 'turn/started' && isObj(params) && params.threadId === this.threadId && isObj(params.turn) && typeof params.turn.id === 'string') this.turnId = params.turn.id
    if (method === 'item/started' && isObj(params) && isObj(params.item) && typeof params.item.id === 'string') {
      const item = params.item
      const summary = typeof item.command === 'string' ? item.command : Array.isArray(item.changes) ? item.changes.map((c) => (isObj(c) ? String(c.path ?? '') : '')).join('\n') : ''
      if (summary) this.summaries.set(item.id as string, summary)
    }
    for (const ev of this.normalizer.handle(method, params)) this.events.push(ev)
  }

  /** 서버가 보낸 요청: 승인·질문은 사용자에게 올리고, 그 밖은 지원하지 않는다고 답한다 */
  private async onServerRequest(method: string, params: unknown): Promise<unknown> {
    const p = isObj(params) ? params : {}
    switch (method) {
      case 'item/commandExecution/requestApproval': {
        const r = await this.prompter.approval('Bash', { command: String(p.command ?? ''), ...(p.reason ? { description: String(p.reason) } : {}) }, { canAlways: true })
        return { decision: r.behavior === 'deny' ? 'decline' : r.updatedPermissions ? 'acceptForSession' : 'accept' }
      }
      case 'item/fileChange/requestApproval': {
        const files = this.summaries.get(String(p.itemId ?? ''))
        const r = await this.prompter.approval('apply_patch', { ...(files ? { path: files } : {}), ...(p.reason ? { description: String(p.reason) } : {}) }, { canAlways: true })
        return { decision: r.behavior === 'deny' ? 'decline' : r.updatedPermissions ? 'acceptForSession' : 'accept' }
      }
      case 'item/permissions/requestApproval': {
        const perms = isObj(p.permissions) ? p.permissions : {}
        const r = await this.prompter.approval('permissions', { description: [p.reason, JSON.stringify(perms)].filter(Boolean).join('\n') }, { canAlways: true })
        if (r.behavior === 'deny') return { permissions: {}, scope: 'turn' }
        const granted: Obj = {}
        if (isObj(perms.network)) granted.network = perms.network
        if (isObj(perms.fileSystem)) granted.fileSystem = perms.fileSystem
        return { permissions: granted, scope: r.updatedPermissions ? 'session' : 'turn' }
      }
      case 'item/tool/requestUserInput': {
        const qs = (Array.isArray(p.questions) ? p.questions : []).filter(isObj)
        const input = {
          questions: qs.map((q) => ({
            question: String(q.question ?? ''),
            header: String(q.header ?? ''),
            multiSelect: false,
            options: (Array.isArray(q.options) ? q.options : []).filter(isObj).map((o) => ({ label: String(o.label ?? ''), description: String(o.description ?? '') }))
          }))
        }
        return answersFrom(await this.prompter.question(input), qs)
      }
      case 'mcpServer/elicitation/request':
        return { action: 'decline', content: null, _meta: null }
      default:
        throw new Error(`지원하지 않는 요청입니다: ${method}`)
    }
  }
}
