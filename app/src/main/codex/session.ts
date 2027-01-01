import type { PermissionResult } from '@anthropic-ai/claude-agent-sdk'
import { buildCodexInput, type CodexUserInput } from '../../core/codexInput'
import { isBuiltinCommand, parseSlash, type CodexSkill } from '../../core/codexCommands'
import { BRIDGE_SERVER, BRIDGE_TOOLS } from '../bridge'
import { CodexNormalizer, codexSubName } from '../../core/codexMessages'
import { InputStream } from '../../core/inputStream'
import type { AgentEvent } from '../../core/sdkMessages'
import { CODEX_PERMISSION_MODES, DEFAULT_CODEX_PERMISSION } from '../../shared/providers'
import type { Attachment } from '../../shared/types'
import { ROOT_AGENT_HINT, SUBAGENT_HINT } from './multiAgentHint'
import { CodexRollouts } from './rollout'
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
  /** Windows인지(기본: 이 프로세스의 플랫폼). Windows에서는 작업 폴더 쓰기 샌드박스를 켠다 */
  windows?: boolean
  /** 에이전트 간 메시지 도구(MCP 서버)의 주소를 얻는다. 없으면 도구를 등록하지 않는다 */
  mcpUrl?: () => Promise<string>
}

/**
 * Windows는 샌드박스를 따로 켜지 않으면(windowsSandbox/readiness가 notConfigured) workspace-write를 읽기 전용으로 낮춘다.
 * 그러면 작업 폴더 안의 파일 복사·제거도 명령마다 승인을 묻는다. 관리자 권한이 필요 없는 unelevated 샌드박스를 thread 설정으로 켠다.
 */
export const WINDOWS_SANDBOX_CONFIG = { windows: { sandbox: 'unelevated' } } as const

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

/** 알림이 없는 동안 rollout(메시지·도구 기록)을 다시 읽는 간격 */
const ROLLOUT_SCAN_MS = 700

/** 서브 이름 읽기(thread/read)를 다시 시도하는 간격 */
const NAME_RETRY_MS = [100, 300, 1000, 3000, 10000]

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
  private rollouts = new CodexRollouts(Date.now(), (ev) => this.events.push(ev), (p) => this.normalizer.threadOfPath(p))
  private rolloutScan: ReturnType<typeof setInterval> | undefined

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
    rpc.onClose(() => {
      clearInterval(this.rolloutScan)
      this.events.end()
    })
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
    const windows = this.opts.windows ?? process.platform === 'win32'
    const mcp = await this.opts.mcpUrl?.().catch(() => undefined) // 도구를 못 열어도 대화는 계속한다
    const config = {
      // 에이전트 협업 도구를 exec 안에서 부르게 한다. 모델이 직접 부르면 메시지 본문이 암호문으로 남아 화면에 보일 수 없다(codex 0.172)
      // 기본 안내문은 도구 위치를 반대로 말하므로 함께 바꾼다
      features: { multi_agent_v2: { non_code_mode_only: false, root_agent_usage_hint_text: ROOT_AGENT_HINT, subagent_usage_hint_text: SUBAGENT_HINT } },
      ...(windows ? WINDOWS_SANDBOX_CONFIG : {}),
      // 앱 소유 도구라 호출 승인을 묻지 않게 한다(승인 요청이 와도 아래 elicitation 처리에서 허용)
      // tool_timeout_sec: 서브에이전트 실행은 기본 300초를 넘는다. supports_parallel_tool_calls: 없으면 두 호출이 차례로 실행된다
      ...(mcp ? { mcp_servers: { [BRIDGE_SERVER]: { url: mcp, default_tools_approval_mode: 'approve', tool_timeout_sec: 86400, supports_parallel_tool_calls: true, tools: Object.fromEntries(BRIDGE_TOOLS.map((t) => [t, { approval_mode: 'approve' }])) } } } : {})
    }
    const base = { cwd: this.opts.cwd, approvalPolicy: mode.approval, sandbox: mode.sandbox, config, ...(this.model ? { model: this.model } : {}) }
    let res: { thread?: { id?: string; path?: string | null }; model?: string } | undefined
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
    if (res?.thread?.path) {
      this.rollouts.setMain(id, res.thread.path)
      this.rolloutScan = setInterval(() => this.rollouts.drain(), ROLLOUT_SCAN_MS)
      this.rolloutScan.unref?.()
    }
    if (fresh && this.opts.name) void this.rpc.request('thread/name/set', { threadId: id, name: this.opts.name }).catch(() => undefined)
    this.events.push({ kind: 'init', sessionId: id, model: typeof res?.model === 'string' ? res.model : undefined })
  }

  /** 지금 턴에 보낸 권한 모드(설정을 바꿔도 다음 턴부터 적용된다) */
  turnPermission: string | undefined

  /** 사용자 메시지를 새 턴으로 보낸다. 결과는 이벤트로 온다 */
  startTurn(text: string, attachments: Attachment[]): void {
    if (!this.ready) throw new Error('Codex가 아직 시작되지 않았습니다.')
    this.turnId = undefined
    this.interruptPending = false
    // 보내는 시점의 설정으로 고정한다(thread가 열리기를 기다리는 동안 바뀌어도 이 턴에는 영향 없음)
    const mode = permissionOf(this.permission)
    this.turnPermission = mode.id
    const { model, effort } = this
    void this.ready
      .then(async () =>
        this.rpc.request<{ turn?: { id?: string } }>('turn/start', {
          threadId: this.threadId,
          input: await this.inputFor(text, attachments),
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

  /** 입력 아이템. '/스킬이름 요청'이면 스킬 호출 아이템 + 요청 본문으로 보낸다(내장 명령·모르는 이름은 그대로 본문) */
  private async inputFor(text: string, attachments: Attachment[]): Promise<CodexUserInput[]> {
    const slash = parseSlash(text)
    if (!slash || isBuiltinCommand(slash.name)) return buildCodexInput(text, attachments)
    const skill = (await this.listSkills().catch(() => [])).find((s) => s.name === slash.name)
    if (!skill) return buildCodexInput(text, attachments)
    const item: CodexUserInput = { type: 'skill', name: skill.name, path: skill.path }
    return slash.arg || attachments.length > 0 ? [item, ...buildCodexInput(slash.arg, attachments)] : [item]
  }

  private skills: Promise<CodexSkill[]> | undefined

  /** 이 작업 폴더에서 쓸 수 있는 스킬(skills/list, 켜진 것만). 한 번 받으면 이 연결에서는 다시 묻지 않는다 */
  listSkills(): Promise<CodexSkill[]> {
    this.skills ??= (this.ready ?? Promise.resolve())
      .then(() => this.rpc.request<{ data?: { skills?: { name?: unknown; description?: unknown; path?: unknown; enabled?: unknown }[] }[] }>('skills/list', { cwds: [this.opts.cwd] }))
      .then((res) =>
        (res.data ?? [])
          .flatMap((e) => e.skills ?? [])
          .filter((s) => s.enabled !== false && typeof s.name === 'string' && typeof s.path === 'string')
          .map((s) => ({ name: s.name as string, description: typeof s.description === 'string' ? s.description : '', path: s.path as string }))
      )
      .catch((e: Error) => {
        this.skills = undefined // 다음에 다시 시도한다
        throw e
      })
    return this.skills
  }

  /** 대화 압축(thread/compact/start). 끝나면 턴 결과 이벤트로 알린다 */
  compact(): void {
    if (!this.ready) throw new Error('Codex가 아직 시작되지 않았습니다.')
    this.compacting = true
    void this.ready
      .then(() => this.rpc.request('thread/compact/start', { threadId: this.threadId }))
      .catch((e: Error) => {
        this.compacting = false
        this.events.push({ kind: 'result', ok: false, text: e.message })
      })
  }

  /** 압축 중(thread/compacted 또는 turn/completed 중 먼저 오는 것이 끝으로 본다) */
  private compacting = false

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
    clearInterval(this.rolloutScan)
    this.events.end()
    this.rpc.close()
  }

  /**
   * 생성·활동 알림에는 서브의 별명·역할이 없어(codex 0.172는 서브의 thread/started도 보내지 않는다) thread를 읽어 채운다.
   * 생성 직후에는 기록 파일이 아직 비어 읽기가 실패하므로 간격을 늘려 다시 시도한다
   */
  private nameSub(id: string, attempt = 0): void {
    void this.rpc
      .request<{ thread?: unknown }>('thread/read', { threadId: id })
      .then((r) => {
        const name = codexSubName(r?.thread)
        if (name.description || name.type) this.events.push({ kind: 'subName', sub: id, ...name })
      })
      .catch(() => {
        const delay = NAME_RETRY_MS[attempt]
        if (delay === undefined || this.closing) return // 끝내 못 읽어도 대화는 계속한다
        setTimeout(() => this.nameSub(id, attempt + 1), delay).unref?.()
      })
  }

  private onNotification(method: string, params: unknown): void {
    if (this.closing) return
    if (method === 'turn/started' && isObj(params) && params.threadId === this.threadId && isObj(params.turn) && typeof params.turn.id === 'string') this.turnId = params.turn.id
    if (method === 'item/started' && isObj(params) && isObj(params.item) && typeof params.item.id === 'string') {
      const item = params.item
      const summary = typeof item.command === 'string' ? item.command : Array.isArray(item.changes) ? item.changes.map((c) => (isObj(c) ? String(c.path ?? '') : '')).join('\n') : ''
      if (summary) this.summaries.set(item.id as string, summary)
    }
    if (this.compacting && isObj(params) && params.threadId === this.threadId) {
      if (method === 'thread/compacted') {
        this.compacting = false
        this.events.push({ kind: 'result', ok: true, text: '' })
      } else if (method === 'turn/completed') this.compacting = false // 일반 턴 결과가 끝을 알린다
    }
    this.rollouts.drain() // 이 알림보다 먼저 기록된 메시지·도구를 앞에 둔다
    for (const ev of this.normalizer.handle(method, params)) {
      this.events.push(ev)
      if (ev.kind === 'subagent' && ev.phase === 'started') {
        this.rollouts.track(ev.id)
        this.nameSub(ev.id)
      }
    }
    this.rollouts.notice(method, params) // 새 서브가 등록된 뒤에 보낸 쪽 카드를 만든다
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
        // 앱이 연 에이전트 간 메시지 도구의 호출 승인만 허용한다. 그 밖의 MCP 요청은 거절
        return p.serverName === BRIDGE_SERVER ? { action: 'accept', content: null, _meta: null } : { action: 'decline', content: null, _meta: null }
      default:
        throw new Error(`지원하지 않는 요청입니다: ${method}`)
    }
  }
}
