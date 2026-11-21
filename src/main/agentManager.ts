import { accountLabel } from '../core/accountLabel'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import { spawn, type ChildProcess } from 'node:child_process'
import { query, type EffortLevel, type Options, type PermissionMode, type Query, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import { InputStream } from '../core/inputStream'
import { killTree, killTreeSync } from './processTree'
import { buildContent } from '../core/attachments'
import { decideOnLimit, decideOnWake } from '../core/limitFlow'
import { nextResetAt } from '../core/resets'
import { planTranscript } from '../core/transcript'
import { isLimited, normalizeResetsAtMs } from '../core/limits'
import { normalizeSdkMessage, type AgentEvent } from '../core/sdkMessages'
import { promptSender } from '../core/promptSender'
import { AVATAR_PRESETS, DEFAULT_EFFORT, DEFAULT_MODEL, DEFAULT_PERMISSION, EFFORT_LEVELS, MODEL_CHOICES, PERMISSION_MODES, type Account, type AgentMeta, type Attachment, type AgentPatch, type AgentStatus, type ApprovalDecision, type ChatItem, type QuestionAnswer, type PushEvent, type SubagentMeta } from '../shared/types'
import type { AccountService } from './accountService'
import type { FileService } from './fileService'
import { AwaitingTracker, buildToolHooks } from './toolHooks'
import { ApprovalQueue } from './approvals'
import { QuestionQueue } from './questions'
import { hasSession, transferSession } from './sessionTransfer'
import type { AgentRecord, Store } from './store'

interface Located {
  project: string
  agent: AgentRecord
}

/** 에이전트에 보낼 한 번의 사용자 입력 */
interface Outgoing {
  text: string
  attachments: Attachment[]
}

/** 에이전트 1개당 상시 실행되는 claude 프로세스(스트리밍 입력 query 1개) */
interface Session {
  account: Account
  q: Query
  input: InputStream<SDKUserMessage>
  proc: { child?: ChildProcess }
  /** 한 턴(사용자 메시지 1개 → result)이 진행 중 */
  busy: boolean
  /** 중단(interrupt)을 요청했고 결과를 기다리는 중 */
  interrupted: boolean
  /** 우리가 닫는 중(정상 종료/재시작) */
  closing: boolean
  dirs: Set<string>
}

const MAX_SUB_ITEMS = 500
const MAX_TIMER_MS = 2 ** 31 - 1
const START_STAGGER_MS = 150
const INTERRUPT_GRACE_MS = 8000

export class AgentManager {
  private sessions = new Map<string, Session>()
  /** 예기치 않은 종료 후 자동 재시작 횟수(턴이 정상 끝나면 초기화) */
  private crashes = new Map<string, number>()
  private timers = new Map<string, NodeJS.Timeout>()
  /** 한도 때문에 시작하지 못한 사용자 메시지. 자동 재개 때 재개 메시지 대신 보낸다. */
  private unsent = new Map<string, Outgoing>()
  /** 작업 중에 연속으로 보낸 사용자 메시지. 현재 실행이 끝나면 차례로 보낸다. */
  private queue = new Map<string, Outgoing[]>()
  private waitAccount = new Map<string, string>()
  /** 에이전트별 서브에이전트(런타임 전용. setStatus가 runtime을 덮어쓰므로 따로 둔다) */
  private subagents = new Map<string, SubagentMeta[]>()
  /** 서브에이전트 대화(런타임 전용, 서브에이전트 id별). 저장하지 않으며 새 실행/삭제 때 부모 목록과 함께 지운다 */
  private subItems = new Map<string, ChatItem[]>()
  /** 서브에이전트를 띄운 도구 호출 id(task_started.tool_use_id) -> 서브에이전트 id. 메시지의 parent_tool_use_id로 귀속한다 */
  private subByTool = new Map<string, string>()
  /** 서브에이전트가 아직 시작되지 않은 Agent 호출의 지시(도구 호출 id → 지시) */
  private agentPrompts = new Map<string, { text: string; from: string }>()
  private resetTimer: NodeJS.Timeout | undefined
  /** 도구 사용 승인 요청 대기열(canUseTool). 대기 중이면 에이전트 표시를 '승인 대기'로 바꾼다 */
  private approvals = new ApprovalQueue((id) => {
    this.setAwaiting(id, this.approvals.list(id).length > 0 || this.questions.list(id).length > 0)
    this.notify.snapshot()
  })
  /** 질문 도구(AskUserQuestion) 대기열. 대기 중이면 승인과 같이 '승인 대기' 표시 */
  private questions = new QuestionQueue((id) => {
    this.setAwaiting(id, this.approvals.list(id).length > 0 || this.questions.list(id).length > 0)
    this.notify.snapshot()
  })

  constructor(
    private store: Store,
    private accounts: AccountService,
    private files: FileService,
    private notify: { snapshot(): void; push(e: PushEvent): void }
  ) {}

  // ---------- 조회/관리 ----------

  metas(project: string): AgentMeta[] {
    return this.store.agentsOf(project).map((a) => {
      const rt = this.store.runtime.get(a.id)
      return { id: a.id, name: a.name, subagents: this.subagents.get(a.id) ?? [], status: rt?.status ?? 'idle', waitUntil: rt?.waitUntil, awaiting: rt?.awaiting || undefined, model: a.model, effort: a.effort, avatar: a.avatar, contextPercent: a.contextPercent, contextMax: a.contextMax, modelSetting: a.modelSetting ?? DEFAULT_MODEL, effortSetting: a.effortSetting ?? DEFAULT_EFFORT, permissionSetting: a.permissionSetting ?? DEFAULT_PERMISSION, approvals: this.approvals.list(a.id), questions: this.questions.list(a.id) }
    })
  }

  runningNames(project: string): string[] {
    return this.store.agentsOf(project).filter((a) => this.store.runtime.get(a.id)?.status === 'running').map((a) => a.name)
  }

  items(agentId: string): ChatItem[] {
    return this.subItems.get(agentId) ?? this.store.findAgent(agentId)?.agent.items ?? []
  }

  create(project: string, name: string): string {
    const list = this.store.agentsOf(project)
    const agent: AgentRecord = { id: randomUUID(), name: name.trim() || `에이전트 ${list.length + 1}`, items: [] }
    list.push(agent)
    this.store.save()
    this.notify.snapshot()
    this.startSession({ project, agent })
    return agent.id
  }

  // ---------- 상시 프로세스 수명 ----------

  /** 앱 시작 시: 모든 프로젝트의 모든 에이전트 프로세스를 시작한다(부하 분산을 위해 조금씩 간격을 둔다). */
  async startAll(): Promise<void> {
    for (const project of this.store.data.projects) {
      for (const agent of [...this.store.agentsOf(project)]) {
        if (this.startSession({ project, agent })) await new Promise((r) => setTimeout(r, START_STAGGER_MS))
      }
    }
  }

  /** 프로젝트를 추가했을 때: 그 프로젝트의 에이전트를 모두 시작 */
  startProject(project: string): void {
    for (const agent of this.store.agentsOf(project)) this.startSession({ project, agent })
  }

  /** 프로젝트를 제거할 때: 그 프로젝트의 에이전트 프로세스를 모두 종료 */
  stopProject(project: string): void {
    for (const a of this.store.agentsOf(project)) {
      this.stop(a.id)
      this.closeSession(a.id)
    }
  }

  /** 계정 전환 시: 모든 에이전트를 새로 시작한다. 작업 중이던 에이전트는 중단된다(except는 호출자가 직접 처리). */
  restartAll(exceptId?: string, onlyIdle = false): void {
    for (const project of this.store.data.projects) {
      for (const agent of this.store.agentsOf(project)) {
        if (agent.id === exceptId || (onlyIdle && (this.sessions.get(agent.id)?.busy || this.unsent.has(agent.id) || this.timers.has(agent.id) || ['waiting_limit', 'limited'].includes(this.store.runtime.get(agent.id)?.status ?? '')))) continue
        this.restartSession({ project, agent })
      }
    }
  }

  /** 세션을 닫고(작업 중이면 중단 표시) 현재 활성 계정으로 새로 연다. 대기·한도 상태는 해제한다. */
  private restartSession(loc: Located, fresh = false): void {
    const id = loc.agent.id
    const s = this.sessions.get(id)
    this.cancelTimer(id)
    this.waitAccount.delete(id)
    if (s?.busy) this.item(loc, 'system', '계정 전환으로 작업을 중단했습니다.')
    this.closeSession(id)
    if (fresh) delete loc.agent.sessionId
    this.setStatus(id, 'idle')
    this.startSession(loc)
    // 중단 직후·한도 대기 중에 쌓인 메시지는 버리지 않고 새 프로세스로 보낸다
    const pending = this.unsent.get(id) ?? this.queue.get(id)?.shift()
    this.unsent.delete(id)
    if (pending) void this.dispatch(loc, pending)
  }

  /** 프로세스를 시작한다. 이미 있거나, 활성 계정이 없거나, 프로젝트 폴더가 없으면 시작하지 않고 false. */
  private startSession(loc: Located): boolean {
    const { agent, project } = loc
    if (this.sessions.has(agent.id)) return false
    const account = this.accounts.active()
    if (!account || !account.loggedIn || !fs.existsSync(project)) return false
    this.prepareSession(loc, account)
    agent.lastAccountId = account.id

    const input = new InputStream<SDKUserMessage>()
    const abort = new AbortController()
    const holder: { child?: ChildProcess } = {}
    const awaiting = new AwaitingTracker((waiting) => this.setAwaiting(agent.id, waiting))
    const options: Options = {
      cwd: project,
      title: agent.sessionId ? undefined : agent.name,
      // 내장 ListAgents에 이 이름으로 보이도록 프로세스에도 이름을 준다(같은 계정 폴더·같은 cwd일 때 서로 보인다)
      // replay-user-messages: 다른 에이전트가 SendMessage로 보낸 메시지(origin.kind === 'peer')도 출력 스트림에 내보내게 한다
      extraArgs: { name: agent.name, 'replay-user-messages': null },
      env: this.accounts.envFor(account),
      resume: agent.sessionId,
      model: agent.modelSetting ?? DEFAULT_MODEL,
      effort: (agent.effortSetting ?? DEFAULT_EFFORT) as EffortLevel,
      includePartialMessages: true,
      // 서브에이전트의 대화(텍스트)를 받는다. 이것이 없으면 손자 이상(서브가 띄운 서브)의 메시지는 아예 오지 않아 대화·모델이 비어 있다.
      forwardSubagentText: true,
      thinking: { type: 'adaptive', display: 'summarized' }, // 생각 내용을 받아 입력란 위에 보여 주기 위해 요약본을 요청한다
      permissionMode: (agent.permissionSetting ?? DEFAULT_PERMISSION) as PermissionMode,
      allowedTools: ['Read', 'Glob', 'Grep'],
      // 승인이 필요한 도구 호출은 대화 창에 승인 요청으로 올린다(수동=모든 변경, 편집 자동 수락=편집 외, 자동=분류기가 못 정한 것).
      // 질문 도구(AskUserQuestion)는 질문 카드로 답을 받는다. ExitPlanMode(계획 승인)는 일반 승인 요청으로 보인다.
      canUseTool: async (tool, input, o) =>
        tool === 'AskUserQuestion'
          ? this.questions.request(agent.id, input, { signal: o.signal })
          : this.approvals.request(agent.id, tool, input, { signal: o.signal, suggestions: o.suggestions }),
      systemPrompt: { type: 'preset', preset: 'claude_code' },
      abortController: abort,
      // 프로세스를 직접 띄워 PID를 알아 둔다(종료 때 자식까지 확실히 정리하기 위해)
      spawnClaudeCodeProcess: (o) => {
        const child = spawn(o.command, o.args, { cwd: o.cwd, env: o.env as NodeJS.ProcessEnv, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true, signal: o.signal })
        holder.child = child
        return child
      },
      hooks: buildToolHooks(this.files, project, agent, (level) => this.setEffort(agent, level), (subId, level) => this.setSubEffort(agent.id, subId, level), awaiting)
    }
    const session: Session = { account, q: query({ prompt: input, options }), input, proc: holder, busy: false, interrupted: false, closing: false, dirs: new Set() }
    this.sessions.set(agent.id, session)
    this.store.save()
    this.fallbackAuto(loc, session)
    void this.pump(loc, session, awaiting)
    return true
  }

  /**
   * 자동 모드는 모델·계정에 따라 쓸 수 없을 수 있다(ModelInfo.supportsAutoMode). 저장값이 자동인데 이 모델이 지원하지 않는다고
   * 확인되면 이번 프로세스만 수동(default)으로 바꾸고 알린다. 저장값은 그대로 둔다. 확인에 실패하면 아무것도 하지 않는다.
   */
  private fallbackAuto(loc: Located, s: Session): void {
    if ((loc.agent.permissionSetting ?? DEFAULT_PERMISSION) !== 'auto') return
    const alias = loc.agent.modelSetting ?? DEFAULT_MODEL
    void s.q
      .supportedModels()
      .then((models) => {
        const m = models.find((x) => x.value === alias)
        if (m?.supportsAutoMode !== false || this.sessions.get(loc.agent.id) !== s || (loc.agent.permissionSetting ?? DEFAULT_PERMISSION) !== 'auto') return
        void s.q.setPermissionMode('default').catch(() => undefined)
        this.item(loc, 'system', '선택한 모델이 자동 모드를 지원하지 않아 수동 모드로 실행합니다.')
      })
      .catch(() => undefined)
  }

  /** 도구 승인 요청에 응답한다 */
  answerApproval(agentId: string, requestId: string, decision: ApprovalDecision): void {
    this.locate(agentId)
    this.approvals.answer(agentId, requestId, decision)
  }

  /** 질문 도구 요청에 응답한다(null=건너뛰기) */
  answerQuestion(agentId: string, requestId: string, answer: QuestionAnswer): void {
    this.locate(agentId)
    this.questions.answer(agentId, requestId, answer)
  }

  /** 프로세스를 종료한다(입력 종료 → 잠시 뒤에도 살아 있으면 프로세스 트리 강제 종료). */
  private closeSession(agentId: string): void {
    this.approvals.clear(agentId)
    this.questions.clear(agentId)
    const s = this.sessions.get(agentId)
    if (!s) return
    this.sessions.delete(agentId)
    s.closing = true
    s.input.end()
    const child = s.proc.child
    try {
      s.q.close()
    } catch {
      /* 무시 */
    }
    if (child?.pid) setTimeout(() => child.exitCode === null && killTree(child.pid), 3000).unref()
  }

  rename(agentId: string, name: string): void {
    const loc = this.locate(agentId)
    const trimmed = name.trim()
    if (!trimmed) throw new Error('에이전트 이름을 입력하세요.')
    const prev = loc.agent.name
    loc.agent.name = trimmed
    if (prev !== trimmed) this.renameRecords(loc.project, prev, trimmed)
    this.store.save()
    this.notify.snapshot()
  }

  /** 초상화/모델/추론 강도 변경. 모델·추론 강도는 이미 실행 중인 작업에는 영향이 없고 다음 실행부터 적용된다. */
  update(agentId: string, patch: AgentPatch): void {
    const loc = this.locate(agentId)
    const check = (value: string | null | undefined, allowed: readonly string[], label: string): void => {
      if (typeof value === 'string' && !allowed.includes(value)) throw new Error(`지원하지 않는 ${label}입니다.`)
    }
    check(patch.avatar, AVATAR_PRESETS, '초상화')
    check(patch.model, MODEL_CHOICES, '모델')
    check(patch.effort, EFFORT_LEVELS, '추론 강도')
    check(patch.permission, PERMISSION_MODES.map((p) => p.id), '권한 모드')
    const apply = (key: 'avatar' | 'modelSetting' | 'effortSetting' | 'permissionSetting', value: string | null | undefined): void => {
      if (value === undefined) return
      if (value === null) delete loc.agent[key]
      else loc.agent[key] = value
    }
    apply('avatar', patch.avatar)
    apply('modelSetting', patch.model)
    apply('effortSetting', patch.effort)
    apply('permissionSetting', patch.permission)
    const s = this.sessions.get(agentId)
    if (s) {
      // 상시 프로세스에는 바로 적용한다(진행 중인 턴이 있으면 다음 응답부터)
      if (patch.model !== undefined) void s.q.setModel(loc.agent.modelSetting ?? DEFAULT_MODEL).catch(() => undefined)
      if (patch.permission !== undefined) {
        void s.q.setPermissionMode((loc.agent.permissionSetting ?? DEFAULT_PERMISSION) as PermissionMode).catch(() => this.item(loc, 'system', '권한 모드를 바꾸지 못했습니다. 다음 실행부터 적용됩니다.'))
      }
      if (patch.effort !== undefined) void s.q.applyFlagSettings({ effortLevel: (loc.agent.effortSetting ?? DEFAULT_EFFORT) as EffortLevel }).catch(() => undefined)
    }
    this.store.save()
    this.notify.snapshot()
  }

  /** 실행 중이어도 즉시 제거한다: 진행 중인 실행을 중단하고 타이머를 해제한 뒤 목록에서 지운다. */
  delete(agentId: string): void {
    const loc = this.locate(agentId)
    this.stop(agentId)
    this.closeSession(agentId)
    const list = this.store.agentsOf(loc.project)
    list.splice(list.indexOf(loc.agent), 1)
    this.store.runtime.delete(agentId)
    this.unsent.delete(agentId)
    this.queue.delete(agentId)
    this.clearSubagents(agentId)
    this.store.save()
    this.notify.snapshot()
  }

  /** 앱 종료 시 실행 중인 세션과 타이머를 정리 */
  shutdown(): void {
    clearTimeout(this.resetTimer)
    for (const t of this.timers.values()) clearTimeout(t)
    this.timers.clear()
    for (const id of this.sessions.keys()) { this.approvals.clear(id); this.questions.clear(id) }
    for (const s of this.sessions.values()) {
      s.closing = true
      s.input.end()
      try {
        s.q.close()
      } catch {
        /* 무시 */
      }
      killTreeSync(s.proc.child?.pid) // 종료 중에는 기다릴 수 없으니 즉시 트리째 정리
    }
    this.sessions.clear()
  }

  // ---------- 계정 한도 초기화 기록 ----------

  /**
   * limitedUntil이 지난 계정을 해제하고 계정당 한 번만 '한도 초기화'를 모든 프로젝트 로그에 기록한 뒤,
   * 다음 초기화 시각에 다시 실행되도록 타이머를 건다. 앱 시작 시, 한도 도달 직후, 대기 해제 시 호출한다.
   */
  sweepResets(): void {
    const now = Date.now()
    const released = this.accounts.clearExpired(now, (a) => {
      for (const project of this.store.data.projects) {
        this.store.addLog(project, { kind: 'limit_reset', text: `사용량 한도 초기화: ${accountLabel(a)}`, agentName: '시스템' })
      }
    })
    if (released.length > 0) this.notify.snapshot()
    clearTimeout(this.resetTimer)
    const next = nextResetAt(this.accounts.list(), now)
    if (next !== undefined) {
      this.resetTimer = setTimeout(() => this.sweepResets(), Math.min(next - now + 500, MAX_TIMER_MS))
    }
  }

  // ---------- 메시지 전송 / 중단 ----------

  /** 메시지를 에이전트 프로세스에 보내고 바로 반환한다(진행 상황은 이벤트로 전달). */
  send(agentId: string, text: string, attachments: Attachment[] = []): void {
    const loc = this.locate(agentId)
    const prompt = text.trim()
    if (!prompt && attachments.length === 0) return
    const busy = this.sessions.get(agentId)?.busy === true
    const isClear = prompt === '/clear' && attachments.length === 0
    if (busy && isClear) throw new Error('작업 중에는 /clear를 사용할 수 없습니다. 먼저 중단하세요.')
    this.cancelTimer(agentId)
    if (isClear) {
      this.clear(loc)
      return
    }
    const isImage = (a: Attachment): boolean => !!a.thumb
    const files = attachments.filter((a) => !isImage(a)).map((a) => a.name)
    const images = attachments.filter(isImage).map((a) => a.thumb as string)
    this.item(loc, 'user', prompt, undefined, files.length > 0 ? files : undefined, images.length > 0 ? images : undefined)
    const out = { text: prompt, attachments: attachments.map(({ thumb: _t, ...a }) => a) }
    if (busy || this.sessions.get(agentId)?.interrupted) {
      const q = this.queue.get(agentId) ?? []
      q.push(out)
      this.queue.set(agentId, q)
      return
    }
    void this.dispatch(loc, out)
  }

  /** /clear: 화면의 대화 내역을 비우고 세션도 끊는다(프로세스를 새 세션으로 다시 연다). */
  private clear(loc: Located): void {
    const { agent } = loc
    agent.items = []
    delete agent.lastAccountId
    delete agent.contextPercent
    this.store.save()
    this.restartSession(loc, true)
    this.notify.push({ type: 'cleared', agentId: agent.id })
  }

  /** 진행 중인 작업만 중단한다(프로세스는 유지). */
  stop(agentId: string): void {
    this.cancelTimer(agentId)
    this.unsent.delete(agentId)
    this.queue.delete(agentId)
    this.approvals.clear(agentId)
    this.questions.clear(agentId)
    const s = this.sessions.get(agentId)
    if (s?.busy && !s.interrupted) {
      s.interrupted = true
      void s.q.interrupt().catch(() => undefined)
      // 중단 결과가 오지 않으면 프로세스를 새로 연다
      setTimeout(() => {
        const loc = this.store.findAgent(agentId)
        if (loc && this.sessions.get(agentId) === s && s.interrupted) {
          this.item(loc, 'system', '작업을 중단했습니다.')
          s.busy = false
          this.restartSession(loc)
        }
      }, INTERRUPT_GRACE_MS).unref()
    } else if (!s && this.store.runtime.get(agentId)?.status !== undefined) {
      this.setStatus(agentId, 'idle')
    }
  }

  // ---------- 전달 / 턴 처리 ----------

  /** 활성 계정의 프로세스에 메시지를 한 턴으로 보낸다. 계정이 없거나 한도면 처리한다. */
  private async dispatch(loc: Located, first: Outgoing): Promise<void> {
    const id = loc.agent.id
    const out = first
    try {
      for (;;) {
        const account = this.accounts.active()
        if (!account) {
          this.item(loc, 'system', '등록된 계정이 없습니다. 상단의 계정 메뉴에서 계정을 등록하고 로그인하세요.')
          this.queue.delete(id)
          this.setStatus(id, 'error')
          return
        }
        if (isLimited(account, Date.now())) {
          // 이미 한도인 계정이 활성 상태: 새 도달 기록 없이 후속 처리만
          this.unsent.set(id, out)
          const next = this.afterLimit(loc, account)
          if (!next) return
          this.unsent.delete(id)
          continue
        }
        let s = this.sessions.get(id)
        if (s && s.account.id !== account.id) {
          this.closeSession(id)
          s = undefined
        }
        if (!s) {
          this.startSession(loc)
          s = this.sessions.get(id)
        }
        if (!s) {
          this.item(loc, 'system', '에이전트 프로세스를 시작하지 못했습니다. 프로젝트 폴더와 계정 로그인을 확인하세요.')
          this.setStatus(id, 'error')
          return
        }
        this.beginTurn(loc, s, out)
        return
      }
    } catch (e) {
      this.queue.delete(id)
      this.item(loc, 'system', `오류: ${(e as Error).message}`)
      this.setStatus(id, 'error')
    }
  }

  private beginTurn(loc: Located, s: Session, out: Outgoing): void {
    const { agent } = loc
    this.clearSubagents(agent.id) // 새 턴: 이전 서브에이전트 목록·대화 초기화
    s.busy = true
    s.interrupted = false
    this.setStatus(agent.id, 'running')
    agent.lastAccountId = s.account.id
    this.store.save()
    let content: string | ReturnType<typeof buildContent>['content'] = out.text
    if (out.attachments.length > 0) {
      const built = buildContent(out.text, out.attachments)
      content = built.content
      const fresh = built.dirs.filter((d) => !s.dirs.has(d))
      if (fresh.length > 0) {
        for (const d of fresh) s.dirs.add(d)
        void s.q.applyFlagSettings({ permissions: { additionalDirectories: [...s.dirs] } }).catch(() => undefined)
      }
    }
    s.input.push({ type: 'user', message: { role: 'user', content }, parent_tool_use_id: null } as SDKUserMessage)
  }

  /** 한 턴이 끝났을 때: 다음 대기 메시지가 있으면 보내고, 없으면 유휴로 */
  private endTurn(loc: Located, s: Session): void {
    const id = loc.agent.id
    s.busy = false
    this.files.clearAgent(id)
    this.stopSubagents(id)
    if (s.interrupted) {
      s.interrupted = false
      this.item(loc, 'system', '작업을 중단했습니다.')
      this.setStatus(id, 'idle')
    }
    this.crashes.delete(id)
    const next = this.queue.get(id)?.shift()
    if (next) this.beginTurn(loc, s, next)
    else if (this.store.runtime.get(id)?.status === 'running') this.setStatus(id, 'idle')
  }

  /** 프로세스의 출력 스트림을 끝까지 처리한다. 스트림이 끝나면 프로세스가 종료된 것이다. */
  private async pump(loc: Located, s: Session, awaiting: AwaitingTracker): Promise<void> {
    const { agent } = loc
    const { account, q } = s
    let limit: { resetsAt?: number } | undefined
    let lastRejectedResetsAt: number | undefined
    try {
      for await (const raw of q) {
        if (s.closing) break
        for (const ev of normalizeSdkMessage(raw)) {
          switch (ev.kind) {
            case 'init':
              this.setSession(agent, ev.sessionId)
              this.setModel(agent, ev.model)
              break
            case 'title':
              this.setName(agent, ev.title)
              break
            case 'delta': {
              const target = ev.sub ? this.subByTool.get(ev.sub) : agent.id
              if (target) this.notify.push({ type: 'delta', agentId: target, text: ev.text })
              break
            }
            case 'thinking': {
              const target = ev.sub ? this.subByTool.get(ev.sub) : agent.id
              if (target) this.notify.push({ type: 'thinking', agentId: target, text: ev.text })
              break
            }
            case 'text':
            case 'tool': {
              const kind = ev.kind === 'text' ? 'assistant' : 'tool'
              const text = ev.kind === 'text' ? ev.text : ev.summary
              const tool = ev.kind === 'tool' ? ev.name : undefined
              const input = ev.kind === 'tool' ? ev.input : undefined
              if (!ev.sub) this.item(loc, kind, text, tool, undefined, undefined, undefined, input)
              else this.subItem(ev.sub, kind, text, tool, input)
              if (ev.kind === 'tool' && ev.name === 'Agent' && ev.id) this.onAgentCall(loc, ev.id, ev.sub, ev.input)
              break
            }
            case 'peer':
              if (ev.sub) this.subItem(ev.sub, 'peer', ev.text, undefined, undefined, ev.fromTool ? this.subagentLabel(agent.id, ev.fromTool) : ev.from)
              else this.item(loc, 'peer', ev.text, undefined, undefined, undefined, ev.from)
              break
            case 'toolResult':
              awaiting.remove(ev.id)
              break
            case 'subModel':
              this.setSubagent(agent.id, this.subByTool.get(ev.sub), (x) => (x.model === ev.model ? false : ((x.model = ev.model), true)))
              break
            case 'subagent':
              this.onSubagent(agent.id, ev)
              break
            case 'rateLimit':
              this.accounts.updateUsage(account.id, ev.info, Date.now())
              if (ev.info.status === 'rejected') {
                lastRejectedResetsAt = ev.info.resetsAt === undefined ? undefined : normalizeResetsAtMs(ev.info.resetsAt)
                limit ??= { resetsAt: lastRejectedResetsAt }
              }
              this.notify.snapshot()
              break
            case 'assistantError':
              if (ev.error === 'rate_limit') limit ??= { resetsAt: lastRejectedResetsAt }
              else this.item(loc, 'system', `오류(${ev.error})`)
              break
            case 'usage':
              // 실행 중 근사: 마지막으로 아는 윈도우 크기로 나눈다(모르면 이전 값 유지)
              if (agent.contextMax) this.setContext(agent, Math.min(100, (ev.tokens / agent.contextMax) * 100), agent.contextMax)
              break
            case 'result':
              if (ev.sessionId) this.setSession(agent, ev.sessionId)
              if (!ev.ok && !limit && !s.interrupted) this.item(loc, 'system', `실행 실패: ${ev.text || '알 수 없는 오류'}`)
              try {
                // 프로세스가 살아 있는 지금 조회한다. 실패하면 근사값을 그대로 둔다.
                const u = await q.getContextUsage({ detail: 'summary' })
                if (typeof u.percentage === 'number') this.setContext(agent, u.percentage, u.maxTokens)
              } catch {
                /* 무시 */
              }
              if (!limit && !s.closing) this.endTurn(loc, s)
              break
          }
        }
        if (limit) break
      }
    } catch (e) {
      if (!limit && !s.closing) {
        this.item(loc, 'system', `오류: ${(e as Error).message}`)
        this.setStatus(agent.id, 'error')
      }
    } finally {
      this.files.clearAgent(agent.id)
      this.stopSubagents(agent.id)
      this.approvals.clear(agent.id)
      this.questions.clear(agent.id)
      this.setAwaiting(agent.id, false)
    }

    if (this.sessions.get(agent.id) === s && !limit) {
      // 우리가 닫지 않았는데 프로세스가 끝났다: 다음 메시지가 올 때 새로 연다
      this.sessions.delete(agent.id)
      this.queue.delete(agent.id)
      if (!s.closing) {
        if (this.store.runtime.get(agent.id)?.status !== 'error') this.item(loc, 'system', '에이전트 프로세스가 종료되었습니다. 다음 메시지를 보내면 다시 시작합니다.')
        this.setStatus(agent.id, 'idle')
        const n = (this.crashes.get(agent.id) ?? 0) + 1
        this.crashes.set(agent.id, n)
        if (n <= 2) {
          // 짧은 지연 뒤 다시 시작(연속 2회까지만)
          setTimeout(() => {
            const cur = this.store.findAgent(agent.id)
            if (cur) this.startSession(cur)
          }, 3000).unref()
        }
      }
      return
    }
    if (limit && this.sessions.get(agent.id) === s) await this.onLimit(loc, s, limit.resetsAt)
  }

  /** 한도 도달: 기록하고 계정 전환 또는 대기를 결정한다. 전환되면 새 계정의 프로세스로 작업을 이어간다. */
  private async onLimit(loc: Located, s: Session, resetsAt: number | undefined): Promise<void> {
    const { account } = s
    const until = this.accounts.markLimited(account.id, resetsAt, Date.now())
    this.store.addLog(loc.project, {
      kind: 'limit_reached',
      text: `사용량 한도 도달: ${accountLabel(account)} (초기화 예정 ${new Date(until).toLocaleString()})`,
      agentName: loc.agent.name
    })
    this.sweepResets() // 다음 초기화 시각에 맞춰 타이머 설정
    this.notify.snapshot()
    const next = this.afterLimit(loc, account)
    this.closeSession(loc.agent.id)
    if (!next) return
    const out = { text: this.store.data.settings.resumeMessage, attachments: [] }
    this.item(loc, 'system', `계정 전환 후 작업을 이어갑니다.\n${out.text}`)
    await this.dispatch(loc, out)
  }

  // ---------- 한도 처리 ----------

  /**
   * resume 전에 세션 transcript가 이 계정 폴더에 있도록 준비한다. 수동 전환, 다른 에이전트의 자동 전환 등
   * 어떤 경로로 계정이 바뀌었든 여기서 한 번에 처리한다(마지막 사용 계정을 복사 원본으로 우선).
   */
  private prepareSession(loc: Located, account: Account): void {
    const { agent, project } = loc
    if (!agent.sessionId) return
    const sessionId = agent.sessionId
    const all = this.accounts.list()
    const plan = planTranscript({
      targetId: account.id,
      lastUsedId: agent.lastAccountId,
      accountIds: all.map((a) => a.id),
      has: (id) => {
        const a = this.accounts.get(id)
        return !!a && hasSession(project, sessionId, a.configDir)
      }
    })
    if (plan.type === 'copy') {
      const from = this.accounts.get(plan.fromId)
      if (from && transferSession(project, sessionId, from.configDir, account.configDir)) return
    }
    if (plan.type === 'missing' || plan.type === 'copy') {
      this.item(loc, 'system', '이전 대화 기록을 이 계정으로 옮기지 못해 대화 문맥이 이어지지 않을 수 있습니다.')
    }
  }

  /** 한도 도달 후 결정에 따라 전환하거나 대기한다. 전환했으면 새 계정을, 아니면 undefined를 반환. */
  private afterLimit(loc: Located, account: Account): Account | undefined {
    const settings = this.store.data.settings
    // 다른 에이전트가 이미 가용한 다른 계정으로 전환해 두었으면 그 계정을 따라간다(전환 로그 중복 방지).
    const active = this.accounts.active()
    if (active && active.id !== account.id && !isLimited(active, Date.now())) return active
    const decision = decideOnLimit({ accounts: this.accounts.list(), limitedId: account.id, now: Date.now(), autoSwitch: settings.autoSwitch })
    if (decision.type === 'switch') {
      const to = this.accounts.get(decision.toId)
      if (to) {
        this.switchAccount(loc, account, to)
        return to
      }
    }
    if (decision.type === 'wait') {
      this.waitFor(loc, account.id, decision.until)
    } else {
      this.setStatus(loc.agent.id, 'limited')
      this.item(loc, 'system', '사용량 한도에 도달했지만 초기화 시각을 알 수 없어 자동 대기하지 않습니다.')
    }
    return undefined
  }

  private switchAccount(loc: Located, from: Account, to: Account): void {
    if (this.accounts.active()?.id === to.id) return
    this.accounts.setActive(to.id) // transcript는 세션을 새로 열 때 prepareSession이 옮긴다
    this.restartAll(loc.agent.id, true) // 한도에 걸리지 않은 다른 에이전트도 새 계정으로 옮긴다(작업 중인 것은 각자 처리)
    this.store.addLog(loc.project, { kind: 'account_switch', text: `계정 전환: ${accountLabel(from)} → ${accountLabel(to)}`, agentName: loc.agent.name })
    this.notify.snapshot()
  }

  private waitFor(loc: Located, accountId: string, until: number): void {
    const id = loc.agent.id
    this.cancelTimer(id)
    this.waitAccount.set(id, accountId)
    const when = new Date(until).toLocaleString()
    if (this.store.data.settings.autoResume) {
      this.setStatus(id, 'waiting_limit', until)
      this.item(loc, 'system', `사용 가능한 계정이 없어 ${when}까지 대기한 뒤 자동으로 재개합니다.`)
      const delay = Math.min(Math.max(until - Date.now(), 0) + 1000, MAX_TIMER_MS)
      this.timers.set(id, setTimeout(() => this.wake(loc), delay))
    } else {
      this.setStatus(id, 'limited', until)
      this.item(loc, 'system', `사용량 한도에 도달했습니다(초기화 예정 ${when}). 자동 재개가 꺼져 있어 직접 메시지를 보내야 합니다.`)
    }
  }

  private wake(loc: Located): void {
    const id = loc.agent.id
    this.timers.delete(id)
    const now = Date.now()
    this.sweepResets() // 초기화 로그는 계정 단위로 sweepResets가 한 번만 기록
    this.notify.snapshot()

    const settings = this.store.data.settings
    const active = this.accounts.active()
    const decision = decideOnWake({ accounts: this.accounts.list(), currentId: active?.id, now, autoSwitch: settings.autoSwitch })
    if (decision.type === 'wait') {
      this.waitFor(loc, this.waitAccount.get(id) ?? '', decision.until)
      return
    }
    if (decision.type === 'stop') {
      this.setStatus(id, 'limited')
      return
    }
    const target = this.accounts.get(decision.accountId)
    if (active && target && target.id !== active.id) this.switchAccount(loc, active, target)
    const out = this.unsent.get(id) ?? { text: settings.resumeMessage, attachments: [] }
    this.unsent.delete(id)
    this.item(loc, 'system', `한도가 초기화되어 작업을 재개합니다: ${out.text}`)
    void this.dispatch(loc, out)
  }

  // ---------- 내부 유틸 ----------

  private locate(agentId: string): Located {
    const loc = this.store.findAgent(agentId)
    if (!loc) throw new Error('존재하지 않는 에이전트입니다.')
    return loc
  }

  private cancelTimer(agentId: string): void {
    const t = this.timers.get(agentId)
    if (t) clearTimeout(t)
    this.timers.delete(agentId)
  }

  /** 권한 승인·질문 대기 표시. 실행 중일 때만 반영하며, setStatus가 runtime을 덮어쓰므로 중단·오류·종료 시 자동으로 해제된다. */
  private setAwaiting(agentId: string, awaiting: boolean): void {
    const rt = this.store.runtime.get(agentId)
    if (!rt || rt.status !== 'running' || !!rt.awaiting === awaiting) return
    this.store.runtime.set(agentId, { ...rt, awaiting })
    this.notify.snapshot()
  }

  private setStatus(agentId: string, status: AgentStatus, waitUntil?: number): void {
    this.store.runtime.set(agentId, { status, waitUntil })
    this.notify.snapshot()
  }

  private onSubagent(agentId: string, ev: Extract<AgentEvent, { kind: 'subagent' }>): void {
    const list = this.subagents.get(agentId) ?? []
    if (ev.phase === 'started') {
      if (list.some((s) => s.id === ev.id)) return
      list.push({ id: ev.id, description: ev.description, type: ev.type, status: 'running', parentId: ev.parentId })
      this.subagents.set(agentId, list)
      if (ev.toolUseId) {
        this.subByTool.set(ev.toolUseId, ev.id)
        this.flushPrompt(ev.toolUseId)
      }
    } else {
      const sub = list.find((s) => s.id === ev.id)
      // 보고는 task_updated(completed)가 먼저 와 상태가 같아져도 처리해야 한다
      if (sub && ev.report) this.deliverReport(sub, ev.report, list)
      if (!sub || sub.status === ev.status) return
      sub.status = ev.status
    }
    this.notify.snapshot()
  }

  /** 중첩 서브에이전트의 보고를 부모 서브에이전트 대화에 peer 말풍선으로 넣는다(최상위 서브의 보고는 origin.peer로 따로 온다) */
  private deliverReport(sub: SubagentMeta, report: string, list: SubagentMeta[]): void {
    if (!sub.parentId) return
    const parent = list.find((s) => s.id === sub.parentId)
    let parentTool: string | undefined
    for (const [tool, id] of this.subByTool) if (id === sub.parentId) parentTool = tool
    if (!parent || !parentTool) return
    const last = (this.subItems.get(parent.id) ?? []).at(-1)
    if (last?.kind === 'peer' && last.text === report) return
    this.subItem(parentTool, 'peer', report, undefined, undefined, promptSender(sub, '서브에이전트'))
  }

  private clearSubagents(agentId: string): void {
    const ids = new Set((this.subagents.get(agentId) ?? []).map((s) => s.id))
    for (const id of ids) this.subItems.delete(id)
    for (const [tool, id] of this.subByTool) if (ids.has(id)) this.subByTool.delete(tool)
    this.subagents.delete(agentId)
  }

  /** 서브에이전트 표시 이름(목록과 같은 규칙: type 우선, 없으면 설명). 못 찾으면 '서브에이전트' */
  private subagentLabel(agentId: string, toolUseId: string): string {
    const id = this.subByTool.get(toolUseId)
    const meta = id ? (this.subagents.get(agentId) ?? []).find((s) => s.id === id) : undefined
    return meta ? promptSender(meta, '서브에이전트') : '서브에이전트'
  }

  /** 서브에이전트 대화 한 줄을 만들어 알린다(귀속 못 하는 메시지는 버린다) */
  private subItem(toolUseId: string, kind: ChatItem['kind'], text: string, tool?: string, input?: unknown, from?: string): void {
    const id = this.subByTool.get(toolUseId)
    if (!id) return
    const list = this.subItems.get(id) ?? []
    const item: ChatItem = { id: randomUUID(), ts: Date.now(), kind, text, tool, input, from }
    list.push(item)
    if (list.length > MAX_SUB_ITEMS) list.splice(0, list.length - MAX_SUB_ITEMS)
    this.subItems.set(id, list)
    this.notify.push({ type: 'item', agentId: id, item })
  }

  /** Agent 도구 호출의 지시(prompt)를 그 서브에이전트 자신의 대화에 peer 말풍선으로 넣는다. 서브에이전트 시작 알림이 더 늦으면 그때 넣는다. */
  private onAgentCall(loc: Located, toolUseId: string, parentTool: string | undefined, input: unknown): void {
    const prompt = typeof input === 'object' && input !== null ? (input as Record<string, unknown>).prompt : undefined
    if (typeof prompt !== 'string' || prompt.trim() === '') return
    const parentId = parentTool ? this.subByTool.get(parentTool) : undefined
    const parent = parentId ? (this.subagents.get(loc.agent.id) ?? []).find((s) => s.id === parentId) : undefined
    this.agentPrompts.set(toolUseId, { text: prompt, from: promptSender(parent, loc.agent.name) })
    this.flushPrompt(toolUseId)
  }

  private flushPrompt(toolUseId: string): void {
    const p = this.agentPrompts.get(toolUseId)
    if (!p || !this.subByTool.has(toolUseId)) return
    this.agentPrompts.delete(toolUseId)
    this.subItem(toolUseId, 'peer', p.text, undefined, undefined, p.from)
  }

  /** 서브에이전트 하나를 고쳐 쓰고, 바뀌었으면(변경 함수가 true) 스냅샷을 보낸다 */
  private setSubagent(agentId: string, subId: string | undefined, change: (s: SubagentMeta) => boolean): void {
    const sub = subId ? (this.subagents.get(agentId) ?? []).find((s) => s.id === subId) : undefined
    if (sub && change(sub)) this.notify.snapshot()
  }

  private setSubEffort(agentId: string, subId: string, level: string): void {
    this.setSubagent(agentId, subId, (s) => (s.effort === level ? false : ((s.effort = level), true)))
  }

  /** 실행이 끝났는데 아직 running인 서브에이전트는 중지로 표시 */
  private stopSubagents(agentId: string): void {
    const running = (this.subagents.get(agentId) ?? []).filter((s) => s.status === 'running')
    if (running.length === 0) return
    for (const s of running) s.status = 'stopped'
    this.notify.snapshot()
  }

  private setSession(agent: AgentRecord, sessionId: string): void {
    if (agent.sessionId === sessionId) return
    agent.sessionId = sessionId
    this.store.save()
  }

  /** 이름은 문자열로 저장되므로, 이전 이름과 같은 작업 기록(marks, 로그)의 이름을 새 이름으로 바꾼다 */
  private renameRecords(project: string, from: string, to: string): void {
    for (const m of Object.values(this.store.data.marks[project] ?? {})) {
      if (m.lastBy === from) m.lastBy = to
      for (const w of m.lastWorks ?? []) if (w.agentName === from) w.agentName = to
      if (m.lastWork?.agentName === from) m.lastWork.agentName = to
    }
    for (const l of this.store.data.logs[project] ?? []) if (l.agentName === from) l.agentName = to
  }

  /** 세션 제목이 바뀌면(/rename) 에이전트 이름도 같게 한다 */
  private setName(agent: AgentRecord, name: string): void {
    if (agent.name === name) return
    const project = this.store.findAgent(agent.id)?.project
    if (project) this.renameRecords(project, agent.name, name)
    agent.name = name
    this.store.save()
    this.notify.snapshot()
  }

  private setModel(agent: AgentRecord, model: string | undefined): void {
    if (!model || agent.model === model) return
    agent.model = model
    this.store.save()
    this.notify.snapshot()
  }

  private setContext(agent: AgentRecord, percent: number, max: number | undefined): void {
    const p = Math.round(percent)
    const m = typeof max === 'number' && max > 0 ? max : agent.contextMax
    if (agent.contextPercent === p && agent.contextMax === m) return
    agent.contextPercent = p
    agent.contextMax = m
    this.store.save()
    this.notify.snapshot()
  }

  private setEffort(agent: AgentRecord, effort: string): void {
    if (agent.effort === effort) return
    agent.effort = effort
    this.store.save()
    this.notify.snapshot()
  }

  private item(loc: Located, kind: ChatItem['kind'], text: string, tool?: string, files?: string[], images?: string[], from?: string, input?: unknown): void {
    const item = this.store.addItem(loc.agent, kind, text, tool, files, images, from, input)
    this.notify.push({ type: 'item', agentId: loc.agent.id, item })
  }
}
