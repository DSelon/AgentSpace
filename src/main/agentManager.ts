import { accountLabel } from '../core/accountLabel'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { spawn, type ChildProcess } from 'node:child_process'
import { query, type EffortLevel, type Options, type PermissionMode, type Query, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import type { AgentEvent } from '../core/sdkMessages'
import { InputStream } from '../core/inputStream'
import { resolveClaudePath } from './claudePath'
import { killTree, killTreeSync } from './processTree'
import { buildContent } from '../core/attachments'
import { decideOnLimit } from '../core/limitFlow'
import { nextResetAt } from '../core/resets'
import { planTranscript } from '../core/transcript'
import { isLimited, normalizeResetsAtMs } from '../core/limits'
import { normalizeSdkMessage } from '../core/sdkMessages'
import { PROVIDER_LABEL, AVATAR_COLORS, DEFAULT_EFFORT, DEFAULT_MODEL, EFFORT_LEVELS, MODEL_CHOICES, defaultPermissionOf, permissionModesOf, type AntigravityModelInfo, type ClaudeModelInfo, type CodexModelInfo, type CommandInfo, type Provider, type Account, type Actor, type AgentMeta, type Attachment, type AgentPatch, type AgentStatus, type ApprovalDecision, type ChatItem, type QuestionAnswer, type PushEvent } from '../shared/types'
import type { AccountService } from './accountService'
import type { FileService } from './fileService'
import { promptSender } from '../core/promptSender'
import { codexModelName } from '../core/modelName'
import { AwaitingTracker, buildToolHooks } from './toolHooks'
import { ApprovalQueue } from './approvals'
import { QuestionQueue } from './questions'
import { hasAgySession, hasCodexSession, hasSession, transferAgySession, transferCodexSession, transferSession } from './sessionTransfer'
import { codexRejectedResetsAt } from '../core/codexUsage'
import { agySelection, splitAgyModel } from '../core/antigravityModels'
import { agyRejectedResetsAt } from '../core/antigravityUsage'
import { CodexQuery } from './codex/session'
import { AntigravityQuery } from './antigravity/session'
import type { AntigravityAccountService } from './antigravity/accountService'
import { savedImagePath } from './imageGeneration'
import { CLAUDE_BRIDGE_TOOL, CLAUDE_LIST_TOOL, McpHub, claudeBridgeServer, type RelayResult } from './bridge'
import { applyOrder } from '../core/agentOrder'
import { codexCommandList, parseSlash } from '../core/codexCommands'
import { CodexRpc, spawnCodexTransport } from './codex/rpc'
import type { AgentRecord, Store } from './store'
import { SubagentTracker } from './subagentTracker'

interface Located {
  project: string
  agent: AgentRecord
}

/** 에이전트에 보낼 한 번의 사용자 입력 */
interface Outgoing {
  text: string
  attachments: Attachment[]
  /** 다른 에이전트가 보낸 메시지면 보낸 쪽 */
  from?: { id: string; name: string }
}

/** 세 제공자(Claude Query, CodexQuery, AntigravityQuery)의 세션이 함께 가진 부분. 출력 스트림을 읽고 중단·종료·설정 변경을 한다 */
interface SessionQuery extends AsyncIterable<unknown> {
  interrupt(): Promise<unknown>
  close(): void
  getContextUsage(opts?: { detail: 'summary' }): Promise<{ percentage?: number; maxTokens?: number }>
}

/** 에이전트 1개당 상시 실행되는 프로세스(Claude: claude 프로세스의 스트리밍 입력 query, Codex: codex app-server 연결, Antigravity: agy acp 연결) */
interface Session {
  provider: Provider
  account: Account
  q: SessionQuery
  /** Codex 세션이면 같은 객체(q)를 Codex 전용 메서드로 다룬다 */
  codex?: CodexQuery
  /** Antigravity 세션이면 같은 객체(q)를 Antigravity 전용 메서드로 다룬다 */
  agy?: AntigravityQuery
  input: InputStream<SDKUserMessage>
  proc: { child?: ChildProcess; pid?: number }
  /** 한 턴(사용자 메시지 1개 → result)이 진행 중 */
  busy: boolean
  /** 중단(interrupt)을 요청했고 결과를 기다리는 중 */
  interrupted: boolean
  /** 우리가 닫는 중(정상 종료/재시작) */
  closing: boolean
  dirs: Set<string>
}

const CLIENT_VERSION = '1.7.0'
const MAX_TIMER_MS = 2 ** 31 - 1
const START_STAGGER_MS = 150
const INTERRUPT_GRACE_MS = 8000
/** 사용자 입력 없이 에이전트끼리 연속으로 주고받을 수 있는 메시지 수(핑퐁 방지). 사용자가 메시지를 보내면 다시 센다 */
export const MAX_RELAYS = 6

export class AgentManager {
  private sessions = new Map<string, Session>()
  /** 예기치 않은 종료 후 자동 재시작 횟수(턴이 정상 끝나면 초기화) */
  private crashes = new Map<string, number>()
  private timers = new Map<string, NodeJS.Timeout>()
  /** 한도 때문에 시작하지 못한 사용자 메시지. 자동 재개 때 재개 메시지 대신 보낸다. */
  private unsent = new Map<string, Outgoing>()
  /** 작업 중에 연속으로 보낸 사용자 메시지. 현재 실행이 끝나면 차례로 보낸다. */
  private queue = new Map<string, Outgoing[]>()
  /** 서브에이전트 목록·대화(런타임 전용) */
  private subs: SubagentTracker
  /** 에이전트별 살아 있는 백그라운드 서브에이전트 id(background_tasks_changed마다 교체). 프로세스가 끝나거나 닫히면 비운다 */
  private backgroundAgents = new Map<string, string[]>()
  private resetTimer: NodeJS.Timeout | undefined
  /** Codex 도구 항목 id -> 파일 추적기에 알린 호출 id들(항목이 끝나면 함께 끝낸다) */
  private codexTools = new Map<string, string[]>()
  /** 도구 사용 승인 요청 대기열(canUseTool). 대기 중이면 에이전트 표시를 '대기 중'으로 바꾼다 */
  private approvals = new ApprovalQueue((id) => {
    this.setAwaiting(id, this.approvals.list(id).length > 0 || this.questions.list(id).length > 0)
    this.notify.snapshot()
  })
  /** 질문 도구(AskUserQuestion) 대기열. 대기 중이면 승인과 같이 '대기 중' 표시 */
  private questions = new QuestionQueue(
    (id) => {
      this.setAwaiting(id, this.approvals.list(id).length > 0 || this.questions.list(id).length > 0)
      this.notify.snapshot()
    },
    // 사용자가 고른 답(또는 건너뛰기)을 사용자 말풍선으로 남긴다. 서브에이전트가 한 질문이면 그 서브 대화에 남긴다
    (id, text, sub) => {
      if (sub && this.subs.list(id).some((x) => x.id === sub)) this.subs.userItem(sub, text)
      else this.item(this.locate(id), 'user', text)
    },
    // 질문 내용을 에이전트 말풍선으로 남긴다(답 말풍선보다 먼저)
    (id, text, sub) => {
      if (sub && this.subs.list(id).some((x) => x.id === sub)) this.subs.agentItem(sub, text)
      else this.item(this.locate(id), 'assistant', text)
    }
  )

  /** Codex가 제공하는 모델 목록(model/list). 비어 있으면 서버 기본값만 쓴다 */
  private codexModels: CodexModelInfo[] = []
  /** Antigravity가 제공하는 모델 목록(agy models). 비어 있으면 서버 기본값만 쓴다 */
  private antigravityModels: AntigravityModelInfo[] = []
  /** '받는 에이전트 id\n보낸 이름' -> 그 이름으로 마지막에 보낸 에이전트 id(이름이 같은 에이전트에게 답장이 엇갈리지 않게) */
  private lastSenders = new Map<string, string>()
  /** 계정별 마지막 Antigravity 사용량 조회 시각(턴마다 조회하되 너무 자주는 안 한다) */
  private agyUsageAt = new Map<string, number>()
  private claudeModels: ClaudeModelInfo[] = []
  private claudeModelsLoading = false

  constructor(
    private store: Store,
    private accounts: AccountService,
    private files: FileService,
    private notify: { snapshot(): void; push(e: PushEvent): void },
    /** Codex 계정. 없으면 Codex 에이전트는 시작하지 않는다 */
    private codexAccounts?: AccountService,
    /** codex app-server 연결을 연다(테스트는 가짜 서버로 바꾼다) */
    private connectCodex: (env: NodeJS.ProcessEnv, cwd: string) => CodexRpc = (env, cwd) => new CodexRpc(spawnCodexTransport(env, cwd)),
    /** Codex 에이전트에 에이전트 간 메시지 도구(MCP)의 주소를 주는 로컬 서버(테스트는 가짜로 바꾼다) */
    private hub: Pick<McpHub, 'urlFor' | 'forget' | 'close'> = new McpHub((from, to, message) => this.relay(from, to, message), (from) => this.listAgents(from)),
    /** Antigravity 계정. 없으면 Antigravity 에이전트는 시작하지 않는다 */
    private antigravityAccounts?: AccountService,
    /** agy acp 연결을 연다(테스트는 가짜 서버로 바꾼다) */
    private connectAgy: (account: Account, cwd: string) => CodexRpc = (account, cwd) => (this.antigravityAccounts as AntigravityAccountService).connect(account, cwd)
  ) {
    this.subs = new SubagentTracker(notify, (id) => { const a = this.store.findAgent(id)?.agent; return a ? this.providerOf(a) : 'claude' })
  }

  /** 사용자 입력 없이 이어진 에이전트 간 메시지 수 */
  private relayCount = 0

  claudeModelList(): ClaudeModelInfo[] {
    return this.claudeModels
  }

  /** Claude 세션에서 모델 목록(별칭 → 실제 모델 id)을 한 번 받아 둔다. 실패하면 다음 세션에서 다시 시도한다 */
  private loadClaudeModels(q: Query): void {
    if (this.claudeModels.length > 0 || this.claudeModelsLoading || typeof q.supportedModels !== 'function') return
    this.claudeModelsLoading = true
    void q
      .supportedModels()
      .then((models) => {
        this.claudeModels = models.map((m) => ({ value: m.value, resolvedModel: m.resolvedModel, displayName: m.displayName }))
        this.notify.snapshot()
      })
      .catch(() => undefined)
      .finally(() => (this.claudeModelsLoading = false))
  }

  setCodexModels(models: CodexModelInfo[]): void {
    this.codexModels = models
    this.notify.snapshot()
  }

  setAntigravityModels(models: AntigravityModelInfo[]): void {
    this.antigravityModels = models
    this.notify.snapshot()
  }

  private providerOf(agent: AgentRecord): Provider {
    return agent.provider ?? 'claude'
  }

  /** 제공자별 계정 서비스(제공자마다 목록·활성 계정·한도 상태가 따로다) */
  private accountsOf(provider: Provider): AccountService | undefined {
    return provider === 'codex' ? this.codexAccounts : provider === 'antigravity' ? this.antigravityAccounts : this.accounts
  }

  /** 모델을 고른 적이 없을 때 선택되어 있는 모델과 추론 강도 */
  private defaultsOf(agent: AgentRecord): { model: string; effort: string } {
    const provider = this.providerOf(agent)
    if (provider === 'claude') return { model: DEFAULT_MODEL, effort: DEFAULT_EFFORT }
    const m = this.codexModels.find((x) => x.id === agent.modelSetting) ?? this.codexModels.find((x) => x.isDefault) ?? this.codexModels[0]
    return { model: m?.id ?? '', effort: m?.defaultEffort ?? '' }
  }

  /**
   * Antigravity의 모델·강도 변경: agy가 알려 준 값만 받고(목록을 아직 못 받았으면 검증하지 않는다), 강도가 붙은 id는 나눈다.
   * 모델만 바꿨는데 지금 강도를 지원하지 않으면 그 모델의 기본 강도로 맞춘다.
   */
  private agyPatch(agent: AgentRecord, patch: AgentPatch): AgentPatch {
    const models = this.antigravityModels
    const picked = typeof patch.model === 'string' ? splitAgyModel(patch.model, models) : undefined
    if (picked && models.length > 0 && !models.some((m) => m.id === picked.model)) throw new Error('지원하지 않는 모델입니다.')
    const current = agySelection(agent, models)
    const info = models.find((m) => m.id === (picked?.model ?? current.model))
    if (typeof patch.effort === 'string' && info && !info.efforts.includes(patch.effort)) throw new Error('지원하지 않는 추론 강도입니다.')
    if (!picked) return patch
    const wanted = patch.effort ?? picked.effort ?? current.effort
    const effort = !info || info.efforts.includes(wanted) ? wanted : info.defaultEffort
    return { ...patch, model: picked.model, effort: effort || null }
  }

  /** agy에 실제로 적용된 모델·강도를 기록한다. 고른 값이 있으면 같게 맞춰, 화면과 agy가 어긋나지 않게 한다 */
  private syncAgyModel(agent: AgentRecord, model: string | undefined, effort: string | undefined): void {
    if (!model) return
    const next = { model, effort, modelSetting: agent.modelSetting === undefined ? undefined : model, effortSetting: agent.effortSetting === undefined && agent.modelSetting === undefined ? undefined : effort }
    if (agent.model === next.model && agent.effort === next.effort && agent.modelSetting === next.modelSetting && agent.effortSetting === next.effortSetting) return
    Object.assign(agent, next)
    for (const key of ['effort', 'modelSetting', 'effortSetting'] as const) if (agent[key] === undefined) delete agent[key]
    this.store.save()
    this.notify.snapshot()
  }

  // ---------- 조회/관리 ----------

  metas(project: string): AgentMeta[] {
    return this.store.agentsOf(project).map((a) => {
      const rt = this.store.runtime.get(a.id)
      // Antigravity는 저장된 값(강도가 붙은 예전 id 포함)을 계열·강도로 풀어, agy에 적용하는 값 그대로 보인다
      const agy = this.providerOf(a) === 'antigravity' ? agySelection(a, this.antigravityModels) : undefined
      const def = agy ?? this.defaultsOf(a)
      return { id: a.id, name: a.name, provider: this.providerOf(a), subagents: this.subs.list(a.id), status: rt?.status ?? 'idle', awaiting: rt?.awaiting || undefined, model: a.model, effort: a.effort, avatarFg: a.avatarFg, avatarBg: a.avatarBg, contextPercent: a.contextPercent, contextMax: a.contextMax, modelSetting: agy?.model ?? a.modelSetting ?? def.model, effortSetting: agy?.effort ?? a.effortSetting ?? def.effort, permissionSetting: a.permissionSetting ?? defaultPermissionOf(this.providerOf(a)), approvals: this.approvals.list(a.id), questions: this.questions.list(a.id) }
    })
  }

  /** 감시기 변경의 주체 추정용: 턴이 실행 중이거나, 턴이 끝났어도 백그라운드 서브에이전트가 살아 있는 에이전트(백그라운드 셸만 있으면 아님) */
  runningNames(project: string): string[] {
    return this.store.agentsOf(project).filter((a) => this.store.runtime.get(a.id)?.status === 'running' || (this.backgroundAgents.get(a.id)?.length ?? 0) > 0).map((a) => a.name)
  }

  /** 감시기 변경의 주체 추정용: 지금 실행 중인 서브에이전트(부모 에이전트 이름과 함께) */
  runningSubagents(project: string): Actor[] {
    return this.store.agentsOf(project).flatMap((a) => this.subs.list(a.id).filter((s) => s.status === 'running').map((s) => ({ agentName: a.name, sub: promptSender(s, '서브에이전트') })))
  }

  /** 서브에이전트 표시 이름(목록과 같은 규칙) */
  subagentName(agentId: string, subId: string): string | undefined {
    const s = this.subs.list(agentId).find((x) => x.id === subId)
    return s && promptSender(s, '서브에이전트')
  }

  /** Codex가 알려 준 생성 이미지 경로(savedPath). 작업 폴더 밖이라도 이 경로 한 파일만 읽을 수 있다 */
  private generatedImages = new Set<string>()

  /** 이미지 생성 카드가 가리키는 파일을 data URL로. 카드에 기록된 savedPath가 아니면 읽지 않는다 */
  async readGeneratedImage(file: string): Promise<string | undefined> {
    if (typeof file !== 'string' || !path.isAbsolute(file)) return undefined
    const key = path.resolve(file)
    const known = this.generatedImages.has(key) || Object.values(this.store.data.agents).some((list) => list.some((a) => a.items.some((i) => savedImagePath(i) === key)))
    return known ? this.files.readImageFile(key) : undefined
  }

  items(agentId: string): ChatItem[] {
    return this.subs.items(agentId) ?? this.store.findAgent(agentId)?.agent.items ?? []
  }

  create(project: string, name: string, provider: Provider = 'claude'): string {
    const list = this.store.agentsOf(project)
    const agent: AgentRecord = { id: randomUUID(), name: name.trim() || `에이전트 ${list.length + 1}`, provider, items: [] }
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

  /** 수동 계정 전환 시: 그 제공자의 모든 에이전트를 새로 시작한다(다른 제공자는 그대로). 작업 중이던 에이전트는 중단된다. */
  restartAll(provider: Provider = 'claude'): void {
    for (const project of this.store.data.projects) {
      for (const agent of this.store.agentsOf(project)) {
        if (this.providerOf(agent) === provider) this.restartSession({ project, agent })
      }
    }
  }

  /** 세션을 닫고(작업 중이면 중단 표시) 현재 활성 계정으로 새로 연다. 대기·한도 상태는 해제한다. */
  private restartSession(loc: Located, fresh = false): void {
    const id = loc.agent.id
    const s = this.sessions.get(id)
    this.cancelTimer(id)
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
    const provider = this.providerOf(agent)
    const account = this.accountsOf(provider)?.active()
    if (!account || !account.loggedIn || !fs.existsSync(project)) return false
    if (provider === 'codex') return this.startCodexSession(loc, account)
    if (provider === 'antigravity') return this.startAgySession(loc, account)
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
      permissionMode: (agent.permissionSetting ?? defaultPermissionOf("claude")) as PermissionMode,
      allowedTools: ['Read', 'Glob', 'Grep', CLAUDE_BRIDGE_TOOL, CLAUDE_LIST_TOOL],
      // 에이전트 간 메시지 도구(앱이 중계). 앱 소유 도구라 승인 없이 허용한다
      mcpServers: { agentspace: claudeBridgeServer(agent.id, (from, to, message) => this.relay(from, to, message), (from) => this.listAgents(from)) },
      // 승인이 필요한 도구 호출은 대화 창에 승인 요청으로 올린다(수동=모든 변경, 편집 자동 수락=편집 외, 자동=분류기가 못 정한 것).
      // 질문 도구(AskUserQuestion)는 질문 카드로 답을 받는다. ExitPlanMode(계획 승인)는 일반 승인 요청으로 보인다.
      canUseTool: async (tool, input, o) =>
        tool === CLAUDE_BRIDGE_TOOL || tool === CLAUDE_LIST_TOOL
          ? { behavior: 'allow', updatedInput: input }
          : tool === 'AskUserQuestion'
            ? this.questions.request(agent.id, input, { signal: o.signal, sub: o.agentID })
            : this.approvals.request(agent.id, tool, input, { signal: o.signal, suggestions: o.suggestions }),
      systemPrompt: { type: 'preset', preset: 'claude_code' },
      abortController: abort,
      pathToClaudeCodeExecutable: resolveClaudePath(),
      // 프로세스를 직접 띄워 PID를 알아 둔다(종료 때 자식까지 확실히 정리하기 위해)
      spawnClaudeCodeProcess: (o) => {
        const child = spawn(o.command, o.args, { cwd: o.cwd, env: o.env as NodeJS.ProcessEnv, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true, signal: o.signal })
        holder.child = child
        return child
      },
      hooks: buildToolHooks(this.files, project, agent, (level) => this.setEffort(agent, level), (subId, level) => this.subs.setSubEffort(agent.id, subId, level), awaiting)
    }
    const session: Session = { provider: 'claude', account, q: query({ prompt: input, options }), input, proc: holder, busy: false, interrupted: false, closing: false, dirs: new Set() }
    this.sessions.set(agent.id, session)
    this.store.save()
    this.fallbackAuto(loc, session)
    this.loadClaudeModels(session.q as Query)
    void this.pump(loc, session, awaiting)
    return true
  }

  /**
   * 자동 모드는 모델·계정에 따라 쓸 수 없을 수 있다(ModelInfo.supportsAutoMode). 저장값이 자동인데 이 모델이 지원하지 않는다고
   * 확인되면 이번 프로세스만 수동(default)으로 바꾸고 알린다. 저장값은 그대로 둔다. 확인에 실패하면 아무것도 하지 않는다.
   */
  private fallbackAuto(loc: Located, s: Session): void {
    if (s.provider !== 'claude' || (loc.agent.permissionSetting ?? defaultPermissionOf('claude')) !== 'auto') return
    const alias = loc.agent.modelSetting ?? DEFAULT_MODEL
    const q = s.q as Query
    void q
      .supportedModels()
      .then((models) => {
        const m = models.find((x) => x.value === alias)
        if (m?.supportsAutoMode !== false || this.sessions.get(loc.agent.id) !== s || (loc.agent.permissionSetting ?? defaultPermissionOf('claude')) !== 'auto') return
        void q.setPermissionMode('default').catch(() => undefined)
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
    this.backgroundAgents.delete(agentId)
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
    if (s.proc.pid) killTree(s.proc.pid) // Codex: thread 기록은 항목마다 디스크에 남으므로 곧바로 트리째 정리한다
    else if (child?.pid) setTimeout(() => child.exitCode === null && killTree(child.pid), 3000).unref()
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

  /** 주어진 id 순서로 에이전트 순서를 바꾼다(목록에 없는 에이전트는 뒤에 그대로 둔다). 서브에이전트는 부모를 따른다. */
  reorder(project: string, ids: string[]): void {
    const list = this.store.agentsOf(project)
    list.splice(0, list.length, ...applyOrder(list, ids))
    this.store.save()
    this.notify.snapshot()
  }

  /** 배지 색/모델/추론 강도 변경. 모델·추론 강도는 이미 실행 중인 작업에는 영향이 없고 다음 실행부터 적용된다. */
  update(agentId: string, patch: AgentPatch): void {
    const loc = this.locate(agentId)
    const check = (value: string | null | undefined, allowed: readonly string[], label: string): void => {
      if (typeof value === 'string' && !allowed.includes(value)) throw new Error(`지원하지 않는 ${label}입니다.`)
    }
    check(patch.avatarFg, AVATAR_COLORS, '글자색')
    check(patch.avatarBg, AVATAR_COLORS, '배경색')
    const provider = this.providerOf(loc.agent)
    if (provider === 'claude') {
      check(patch.model, MODEL_CHOICES, '모델')
      check(patch.effort, EFFORT_LEVELS, '추론 강도')
    } else if (provider === 'antigravity') {
      patch = this.agyPatch(loc.agent, patch)
    } else {
      // Codex가 알려 준 모델·추론 강도만 받는다(목록을 아직 못 받았으면 값을 검증하지 않는다)
      if (this.codexModels.length > 0) {
        check(patch.model, this.codexModels.map((m) => m.id), '모델')
        const efforts = this.codexModels.find((m) => m.id === (typeof patch.model === 'string' ? patch.model : this.defaultsOf(loc.agent).model))?.efforts
        if (efforts && efforts.length > 0) check(patch.effort, efforts, '추론 강도')
      }
    }
    check(patch.permission, permissionModesOf(provider).map((p) => p.id), '권한 모드')
    const apply = (key: 'avatarFg' | 'avatarBg' | 'modelSetting' | 'effortSetting' | 'permissionSetting', value: string | null | undefined): void => {
      if (value === undefined) return
      if (value === null) delete loc.agent[key]
      else loc.agent[key] = value
    }
    apply('avatarFg', patch.avatarFg)
    apply('avatarBg', patch.avatarBg)
    apply('modelSetting', patch.model)
    apply('effortSetting', patch.effort)
    apply('permissionSetting', patch.permission)
    const s = this.sessions.get(agentId)
    if (s?.codex) {
      // Codex는 다음 턴을 보낼 때 바뀐 값을 함께 보낸다
      if (patch.model !== undefined) void s.codex.setModel(loc.agent.modelSetting)
      if (patch.effort !== undefined) void s.codex.setEffort(loc.agent.effortSetting)
      if (patch.permission !== undefined) void s.codex.setPermissionMode(loc.agent.permissionSetting ?? defaultPermissionOf('codex'))
    } else if (s?.agy) {
      // Antigravity는 연결된 세션에 바로 알린다(모델은 다음 응답부터)
      if (patch.model !== undefined || patch.effort !== undefined) {
        const sel = agySelection(loc.agent, this.antigravityModels)
        void s.agy.setModel(sel.model, sel.effort)
      }
      if (patch.permission !== undefined) void s.agy.setPermissionMode(loc.agent.permissionSetting ?? defaultPermissionOf('antigravity'))
    } else if (s) {
      // 상시 프로세스에는 바로 적용한다(진행 중인 턴이 있으면 다음 응답부터)
      const q = s.q as Query
      if (patch.model !== undefined) void q.setModel(loc.agent.modelSetting ?? DEFAULT_MODEL).catch(() => undefined)
      if (patch.permission !== undefined) {
        void q.setPermissionMode((loc.agent.permissionSetting ?? defaultPermissionOf('claude')) as PermissionMode).catch(() => this.item(loc, 'system', '권한 모드를 바꾸지 못했습니다. 다음 실행부터 적용됩니다.'))
      }
      if (patch.effort !== undefined) void q.applyFlagSettings({ effortLevel: (loc.agent.effortSetting ?? DEFAULT_EFFORT) as EffortLevel }).catch(() => undefined)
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
    this.subs.clearSubagents(agentId)
    this.hub.forget(agentId)
    this.store.save()
    this.notify.snapshot()
  }

  /** 앱 종료 시 실행 중인 세션과 타이머를 정리 */
  shutdown(): void {
    this.hub.close()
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
      killTreeSync(s.proc.child?.pid ?? s.proc.pid) // 종료 중에는 기다릴 수 없으니 즉시 트리째 정리
    }
    this.sessions.clear()
  }

  // ---------- 계정 한도 초기화 기록 ----------

  /**
   * limitedUntil이 지난 계정을 해제하고(사용량은 바로 다시 조회), 다음 초기화 시각에 다시 실행되도록 타이머를 건다.
   * 앱 시작 시, 한도 도달 직후, 대기 해제 시 호출한다.
   */
  sweepResets(): void {
    const now = Date.now()
    const services = [this.accounts, this.codexAccounts, this.antigravityAccounts].filter((s): s is AccountService => !!s)
    let any = false
    for (const svc of services) {
      const released = svc.clearExpired(now, (a) => void svc.fetchUsage(a.id).then(() => this.notify.snapshot()))
      if (released.length > 0) any = true
    }
    if (any) this.notify.snapshot()
    clearTimeout(this.resetTimer)
    const next = nextResetAt(services.flatMap((s) => s.list()), now)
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
    this.relayCount = 0 // 사용자가 개입했으니 에이전트 간 연속 메시지 수를 다시 센다
    this.cancelTimer(agentId)
    if (isClear) {
      this.clear(loc)
      return
    }
    if (this.providerOf(loc.agent) === 'codex' && attachments.length === 0 && this.codexCommand(loc, prompt, busy)) return
    if (this.providerOf(loc.agent) === 'antigravity' && attachments.length === 0 && this.agyCommand(loc, prompt)) return
    const isImage = (a: Attachment): boolean => !!a.thumb
    const files = attachments.filter((a) => !isImage(a)).map((a) => a.name)
    const shown = attachments.filter(isImage)
    const images = shown.map((a) => a.thumb as string)
    // 확대 보기용 큰 사본: 하나라도 있으면 images와 같은 길이로 저장(없는 칸은 빈 문자열)
    const fulls = shown.some((a) => a.full) ? shown.map((a) => a.full ?? '') : undefined
    this.item(loc, 'user', prompt, undefined, files.length > 0 ? files : undefined, images.length > 0 ? images : undefined, undefined, undefined, undefined, fulls)
    const out = { text: prompt, attachments: attachments.map(({ thumb: _t, full: _f, ...a }) => a) }
    if (busy || this.sessions.get(agentId)?.interrupted) {
      const q = this.queue.get(agentId) ?? []
      q.push(out)
      this.queue.set(agentId, q)
      return
    }
    void this.dispatch(loc, out)
  }

  /**
   * Codex 슬래시 명령 중 앱이 직접 처리하는 것(/compact, /model). 처리했으면 true. 스킬(/이름)은 처리하지 않고 본문 그대로 보낸다
   * (CodexQuery가 스킬 아이템으로 바꾼다).
   */
  private codexCommand(loc: Located, prompt: string, busy: boolean): boolean {
    const cmd = parseSlash(prompt)
    if (cmd?.name === 'compact') {
      if (busy) throw new Error('작업 중에는 /compact를 사용할 수 없습니다. 먼저 중단하세요.')
      const s = this.sessions.get(loc.agent.id)
      if (!s?.codex) throw new Error('Codex가 아직 시작되지 않았습니다. 잠시 뒤 다시 시도하세요.')
      s.busy = true
      s.interrupted = false
      this.setStatus(loc.agent.id, 'running')
      this.item(loc, 'system', '대화를 압축합니다.')
      s.codex.compact()
      return true
    }
    if (cmd?.name === 'model') {
      if (cmd.arg) {
        this.update(loc.agent.id, { model: cmd.arg })
        this.item(loc, 'system', `모델을 ${this.codexModels.find((m) => m.id === cmd.arg)?.name ?? codexModelName(cmd.arg) ?? cmd.arg}(으)로 바꿨습니다. 다음 턴부터 적용됩니다.`)
      } else {
        const list = this.codexModels.map((m) => m.id).join(', ')
        this.item(loc, 'system', `모델 id를 함께 입력하세요(/model <모델 id>). 사용 가능: ${list || '목록을 아직 받지 못했습니다'}`)
      }
      return true
    }
    return false
  }

  /** Antigravity 슬래시 명령 중 앱이 직접 처리하는 것(/model). 처리했으면 true. 그 밖의 /명령(agy 스킬 등)은 본문 그대로 보낸다 */
  private agyCommand(loc: Located, prompt: string): boolean {
    const cmd = parseSlash(prompt)
    if (cmd?.name !== 'model') return false
    if (cmd.arg) {
      this.update(loc.agent.id, { model: cmd.arg })
      const picked = splitAgyModel(cmd.arg, this.antigravityModels).model
      const name = this.antigravityModels.find((m) => m.id === picked)?.name ?? picked
      const notice = (ok: boolean): void => this.item(loc, 'system', ok ? `모델을 ${name}(으)로 바꿨습니다. 다음 응답부터 적용됩니다.` : `모델을 ${name}(으)로 바꾸지 못했습니다.`)
      const agy = this.sessions.get(loc.agent.id)?.agy
      // 연결된 세션이 있으면 agy에 실제로 적용된 값을 보고 안내한다
      if (agy) void agy.applied().then((m) => notice(m.model === picked))
      else notice(true)
    } else {
      const list = this.antigravityModels.map((m) => m.id).join(', ')
      this.item(loc, 'system', `모델 id를 함께 입력하세요(/model <모델 id>). 사용 가능: ${list || '목록을 아직 받지 못했습니다'}`)
    }
    return true
  }

  /** Antigravity 에이전트의 슬래시 메뉴: 앱이 처리하는 /model + agy가 알려 준 명령(스킬 등). 세션이 없으면 /model만 */
  agyCommands(agentId: string): CommandInfo[] {
    const model: CommandInfo = { name: 'model', description: '다음 응답부터 쓸 모델을 바꿉니다', argumentHint: '<모델 id>' }
    const own = this.sessions.get(agentId)?.agy?.listCommands() ?? []
    return [{ name: 'clear', description: '대화 내역을 비우고 새 대화를 시작합니다', argumentHint: '' }, model, ...own.filter((c) => c.name !== 'model' && c.name !== 'clear')]
  }

  /** Codex 에이전트의 슬래시 메뉴: 앱이 처리하는 명령 + 그 작업 폴더에서 쓸 수 있는 스킬(세션이 없으면 명령만) */
  async codexCommands(agentId: string): Promise<CommandInfo[]> {
    const skills = await this.sessions.get(agentId)?.codex?.listSkills().catch(() => [])
    return codexCommandList(skills ?? [])
  }

  /**
   * 에이전트 간 메시지 중계(send_to_agent). 같은 프로젝트의 다른 에이전트에게 사용자 입력처럼 전달하고 받는 쪽 대화 창에 peer 말풍선으로 보인다.
   * 받는 쪽이 작업 중이거나 한도로 멈춰 있으면 대기열에 둔다(한도 대기 중의 자동 재개 메시지와 섞이지 않는다).
   * 없는 이름·자기 자신·연속 MAX_RELAYS회 초과는 오류를 돌려준다.
   * 이름이 같은 에이전트가 있으면 보낸 쪽은 빼고, 최근에 그 이름으로 나에게 메시지를 보낸 에이전트를 먼저 고른다.
   */
  relay(fromId: string, toName: string, message: string): RelayResult {
    const from = this.store.findAgent(fromId)
    if (!from) return { ok: false, text: '보낸 에이전트를 찾을 수 없습니다.' }
    const text = message.trim()
    const name = toName.trim()
    const list = this.store.agentsOf(from.project)
    const lower = name.toLowerCase()
    const others = list.filter((a) => a.id !== fromId)
    const exact = others.filter((a) => a.name === name)
    const candidates = exact.length > 0 ? exact : others.filter((a) => a.name.toLowerCase() === lower)
    const recent = this.lastSenders.get(`${fromId}\n${lower}`)
    const target = candidates.find((a) => a.id === recent) ?? candidates[0]
    if (!target) {
      if (from.agent.name.toLowerCase() === lower) return { ok: false, text: '자기 자신에게는 메시지를 보낼 수 없습니다.' }
      const names = others.map((a) => a.name)
      return { ok: false, text: `'${name}' 에이전트가 없습니다. 보낼 수 있는 에이전트: ${names.length > 0 ? names.join(', ') : '없음'}` }
    }
    if (!text) return { ok: false, text: '보낼 내용이 비어 있습니다.' }
    if (this.relayCount >= MAX_RELAYS) return { ok: false, text: `사용자 입력 없이 에이전트끼리 ${MAX_RELAYS}회 연속으로 메시지를 주고받아 멈췄습니다. 사용자가 메시지를 보내면 다시 보낼 수 있습니다.` }
    this.relayCount++
    const loc: Located = { project: from.project, agent: target }
    const fromProvider = this.providerOf(from.agent)
    this.item(loc, 'peer', text, undefined, undefined, undefined, from.agent.name, undefined, fromProvider)
    const header = `[${PROVIDER_LABEL[fromProvider]} 에이전트 '${from.agent.name}'가 보낸 메시지]`
    // 모델용 입력에만 붙는 안내(말풍선은 원문 그대로)
    const guide = `(답은 사용자에게 쓰지 말고 send_to_agent(to='${from.agent.name}')로 보내세요. 더 보낼 내용이 없으면 답하지 않습니다.)`
    const out: Outgoing = { text: `${header}\n${text}\n\n${guide}`, attachments: [], from: { id: fromId, name: from.agent.name } }
    const s = this.sessions.get(target.id)
    const status = this.store.runtime.get(target.id)?.status
    const parked = status === 'waiting_limit' || status === 'limited' || this.unsent.has(target.id)
    if (s?.busy || s?.interrupted || parked) {
      const q = this.queue.get(target.id) ?? []
      q.push(out)
      this.queue.set(target.id, q)
      return { ok: true, text: `'${target.name}'에게 전달했습니다. 지금 작업 중이거나 한도로 멈춰 있어 대기열에 두었습니다.` }
    }
    void this.dispatch(loc, out)
    return { ok: true, text: `'${target.name}'에게 전달했습니다.` }
  }

  /** list_agents: 같은 프로젝트의 모든 에이전트(이름·제공자·상태). 호출자는 "(나)"로 표시 */
  listAgents(fromId: string): RelayResult {
    const from = this.store.findAgent(fromId)
    if (!from) return { ok: false, text: '호출한 에이전트를 찾을 수 없습니다.' }
    const lines = this.store.agentsOf(from.project).map((a) => `- ${a.name} (${PROVIDER_LABEL[this.providerOf(a)]}, ${this.store.runtime.get(a.id)?.status ?? 'idle'})${a.id === fromId ? ' (나)' : ''}`)
    return { ok: true, text: lines.join('\n') }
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
        const account = this.accountsOf(this.providerOf(loc.agent))?.active()
        if (!account) {
          this.item(loc, 'system', '등록된 계정이 없습니다. 상단의 계정 메뉴에서 계정을 등록하고 로그인하세요.')
          this.queue.delete(id)
          this.setStatus(id, 'error')
          return
        }
        if (isLimited(account, Date.now())) {
          // 이미 한도인 계정이 활성 상태: 전환하지 않고 그 계정 초기화까지 대기(전환은 새로 한도에 도달한 onLimit에서만)
          this.unsent.set(id, out)
          this.afterLimit(loc, account, false)
          return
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
    this.subs.clearSubagents(agent.id, true) // 새 턴: 끝난 서브에이전트 목록·대화 초기화(아직 도는 백그라운드 서브는 유지)
    s.busy = true
    s.interrupted = false
    // 답장 대상은 지금 처리하는 메시지의 발신자 기준이다(대기열에 넣은 순서가 아니다)
    if (out.from) this.lastSenders.set(`${agent.id}\n${out.from.name.toLowerCase()}`, out.from.id)
    this.setStatus(agent.id, 'running')
    agent.lastAccountId = s.account.id
    this.store.save()
    if (s.codex) {
      s.codex.startTurn(out.text, out.attachments)
      return
    }
    if (s.agy) {
      s.agy.startTurn(out.text, out.attachments)
      return
    }
    let content: string | ReturnType<typeof buildContent>['content'] = out.text
    if (out.attachments.length > 0) {
      const built = buildContent(out.text, out.attachments)
      content = built.content
      const fresh = built.dirs.filter((d) => !s.dirs.has(d))
      if (fresh.length > 0) {
        for (const d of fresh) s.dirs.add(d)
        void (s.q as Query).applyFlagSettings({ permissions: { additionalDirectories: [...s.dirs] } }).catch(() => undefined)
      }
    }
    s.input.push({ type: 'user', message: { role: 'user', content }, parent_tool_use_id: null } as SDKUserMessage)
  }

  /** 한 턴이 끝났을 때: 다음 대기 메시지가 있으면 보내고, 없으면 유휴로 */
  private endTurn(loc: Located, s: Session): void {
    const id = loc.agent.id
    s.busy = false
    // 백그라운드 서브가 살아 있으면 그 서브의 작업 중 표시·파일 작업 표시는 목록이 빌 때(또는 프로세스 종료 때) 정리한다
    if ((this.backgroundAgents.get(id)?.length ?? 0) === 0) this.finishWork(id)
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

  /** 턴이 끝나 남은 작업 표시 정리: 아직 '작업 중'인 파일 표시를 지우고 running 서브는 중지로 표시 */
  private finishWork(id: string): void {
    this.files.clearAgent(id)
    this.subs.stopSubagents(id)
  }

  /**
   * CLI가 사용자 메시지 없이 스스로 연 턴(백그라운드 작업 완료 알림 뒤 등): 메인 출력이 오면 턴이 시작된 것으로 본다.
   * 닫는 중·중단 중이거나 오류·한도 대기 표시 중이면 덮지 않는다. 끝은 result의 endTurn이 처리한다.
   */
  private selfTurn(id: string, s: Session): void {
    if (s.busy || s.closing || s.interrupted) return
    const status = this.store.runtime.get(id)?.status
    if (status !== undefined && status !== 'idle') return
    s.busy = true
    this.setStatus(id, 'running')
  }

  /** 프로세스의 출력 스트림을 끝까지 처리한다. 스트림이 끝나면 프로세스가 종료된 것이다. */
  private async pump(loc: Located, s: Session, awaiting: AwaitingTracker): Promise<void> {
    const { agent } = loc
    const { account, q } = s
    const accounts = this.accountsOf(s.provider)!
    let limit: { resetsAt?: number } | undefined
    let lastRejectedResetsAt: number | undefined
    try {
      for await (const raw of q) {
        if (s.closing) break
        for (const ev of s.codex || s.agy ? [raw as AgentEvent] : normalizeSdkMessage(raw)) {
          switch (ev.kind) {
            case 'init':
              this.setSession(agent, ev.sessionId)
              if (s.provider === 'antigravity') this.syncAgyModel(agent, ev.model, ev.effort)
              else this.setModel(agent, ev.model)
              break
            case 'modelConfig':
              this.syncAgyModel(agent, ev.model, ev.effort)
              break
            case 'title':
              this.setName(agent, ev.title)
              break
            case 'delta': {
              if (!ev.sub) this.selfTurn(agent.id, s)
              const target = ev.sub ? this.subs.subIdOf(ev.sub) : agent.id
              if (target) this.notify.push({ type: 'delta', agentId: target, text: ev.text })
              break
            }
            case 'outTokens': {
              if (!ev.sub) this.selfTurn(agent.id, s)
              const target = ev.sub ? this.subs.subIdOf(ev.sub) : agent.id
              if (target) this.notify.push({ type: 'tokens', agentId: target, tokens: ev.tokens, start: ev.start })
              break
            }
            case 'text':
            case 'tool': {
              if (!ev.sub) this.selfTurn(agent.id, s)
              if (ev.kind === 'tool') {
                const saved = savedImagePath({ tool: ev.name, input: ev.input })
                if (saved) this.generatedImages.add(saved)
              }
              const kind = ev.kind === 'text' ? 'assistant' : 'tool'
              const text = ev.kind === 'text' ? ev.text : ev.summary
              const tool = ev.kind === 'tool' ? ev.name : undefined
              const input = ev.kind === 'tool' ? ev.input : undefined
              if (!ev.sub) this.item(loc, kind, text, tool, undefined, undefined, undefined, input)
              else this.subs.subItem(ev.sub, kind, text, tool, input)
              if (ev.kind === 'tool' && ev.name === 'Agent' && ev.id) this.subs.onAgentCall(agent, ev.id, ev.sub, ev.input)
              if (ev.kind === 'tool' && ev.name === 'SendMessage' && ev.id) this.subs.onSendMessage(agent, ev.id, ev.sub, ev.input)
              if ((s.codex || s.agy) && ev.kind === 'tool') this.codexToolStart(loc, ev)
              break
            }
            case 'peer':
              if (ev.sub) {
                if (this.subs.isEcho(ev.sub, ev.text) || (ev.fromTool && this.subs.endsWithPeer(ev.sub, ev.text))) break // 이미 보이는 메시지의 사본
                this.subs.subItem(ev.sub, 'peer', ev.text, undefined, undefined, ev.fromTool ? this.subs.subagentLabel(agent.id, ev.fromTool) : ev.from || agent.name)
              } else this.item(loc, 'peer', ev.text, undefined, undefined, undefined, ev.from, undefined, this.providerOf(agent))
              break
            case 'toolResult':
              awaiting.remove(ev.id)
              if (s.codex || s.agy) this.codexToolEnd(ev.id, ev.ok !== false)
              if (ev.ok === false) this.subs.onToolFailed(ev.id)
              break
            case 'usageInfo':
              this.accountsOf(s.provider)?.setUsage(account.id, ev.usage)
              this.notify.snapshot()
              break
            case 'limitReached':
              limit ??= { resetsAt: ev.resetsAt }
              break
            case 'context': {
              const max = ev.max ?? agent.contextMax
              if (max) this.setContext(agent, Math.min(100, (ev.tokens / max) * 100), max)
              break
            }
            case 'subLink':
              this.subs.linkAgent(agent.id, ev.sub, ev.agentId)
              break
            case 'subModel':
              if (ev.model) this.subs.setSubagent(agent.id, this.subs.subIdOf(ev.sub), (x) => (x.model === ev.model ? false : ((x.model = ev.model), true)))
              if (ev.effort) this.subs.setSubagent(agent.id, this.subs.subIdOf(ev.sub), (x) => (x.effort === ev.effort ? false : ((x.effort = ev.effort), true)))
              break
            case 'subName':
              // subIdOf는 새 턴이 지운 서브를 작업 중으로 되살리므로 쓰지 않는다. 이 이벤트를 내는 Codex·agy는 호출 키가 곧 서브 id다
              this.subs.nameSubagent(agent.id, ev.sub, ev)
              break
            case 'subagent':
              this.subs.onSubagent(agent.id, ev)
              break
            case 'backgroundAgents':
              this.backgroundAgents.set(agent.id, ev.ids)
              if (ev.ids.length === 0 && !s.busy) this.finishWork(agent.id) // 턴이 끝난 뒤 마지막 백그라운드 서브가 끝남: 미뤄 둔 정리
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
              if (s.agy) {
                // 한도 오류가 문구로 알려지지 않은 실패도 사용량 조회로 한도인지 가린다(한도면 실패 안내를 남기지 않는다)
                const failed = !ev.ok && !limit && !s.interrupted
                const checked = this.agyAfterTurn(accounts, account.id, failed)
                // 성공한 턴은 조회(최대 30초)를 기다리지 않는다. 실패한 턴만 한도 판정을 기다린다
                const resetsAt = failed ? await checked : undefined
                if (resetsAt !== undefined) limit = { resetsAt }
              }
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
      if (this.sessions.get(agent.id) === s) this.backgroundAgents.delete(agent.id) // 닫은 경우는 closeSession이 비웠고, 새 프로세스 것일 수 있다
      this.files.clearAgent(agent.id)
      this.subs.stopSubagents(agent.id)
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
    const accounts = this.accountsOf(s.provider)!
    // Codex·Antigravity: 이벤트에 초기화 시각이 없으면 한도 조회로 알아낸다(없으면 기본 대기)
    if (resetsAt === undefined && s.provider !== 'claude') resetsAt = await this.limitResetsAt(s.provider, accounts, account.id)
    const until = accounts.markLimited(account.id, resetsAt, Date.now())
    this.store.addLog(loc.project, {
      kind: 'limit_reached',
      text: `사용량 한도 도달: ${accountLabel(account)} (초기화 예정 ${new Date(until).toLocaleString()})`,
      agentName: loc.agent.name
    })
    this.sweepResets() // 다음 초기화 시각에 맞춰 타이머 설정
    this.notify.snapshot()
    const next = this.afterLimit(loc, account, true)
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

  /**
   * 한도 도달 후 결정에 따라 전환하거나 대기한다. 전환했으면 새 계정을, 아니면 undefined를 반환.
   * allowSwitch=false(이미 한도인 활성 계정을 만난 경우)에는 전환하지 않고 그 계정 초기화까지 대기만 한다.
   */
  private afterLimit(loc: Located, account: Account, allowSwitch: boolean): Account | undefined {
    const provider = this.providerOf(loc.agent)
    const accounts = this.accountsOf(provider)!
    const decision = decideOnLimit({
      accounts: accounts.list(),
      limitedId: account.id,
      now: Date.now(),
      autoSwitch: allowSwitch && this.store.data.settings.autoSwitch
    })
    if (decision.type === 'switch') {
      const to = accounts.get(decision.toId)
      if (to) {
        this.switchAccount(loc, account, to)
        return to
      }
    }
    if (decision.type === 'wait') {
      this.waitFor(loc, decision.until)
    } else {
      this.setStatus(loc.agent.id, 'limited')
      this.item(loc, 'system', '사용량 한도에 도달했지만 초기화 시각을 알 수 없어 자동 대기하지 않습니다.')
    }
    return undefined
  }

  private switchAccount(loc: Located, from: Account, to: Account): void {
    const accounts = this.accountsOf(this.providerOf(loc.agent))!
    if (accounts.active()?.id === to.id) return
    accounts.setActive(to.id) // transcript는 세션을 새로 열 때 prepareSession이 옮긴다
    this.store.addLog(loc.project, { kind: 'account_switch', text: `계정 전환: ${accountLabel(from)} → ${accountLabel(to)}`, agentName: loc.agent.name })
    this.notify.snapshot()
  }

  private waitFor(loc: Located, until: number): void {
    const id = loc.agent.id
    this.cancelTimer(id)
    const when = new Date(until).toLocaleString()
    if (this.store.data.settings.autoResume) {
      this.setStatus(id, 'waiting_limit')
      this.item(loc, 'system', `${when}까지 대기한 뒤 자동으로 재개합니다.`)
      const delay = Math.min(Math.max(until - Date.now(), 0) + 1000, MAX_TIMER_MS)
      this.timers.set(id, setTimeout(() => this.wake(loc), delay))
    } else {
      this.setStatus(id, 'limited')
      this.item(loc, 'system', `사용량 한도에 도달했습니다(초기화 예정 ${when}). 자동 재개가 꺼져 있어 직접 메시지를 보내야 합니다.`)
    }
  }

  private wake(loc: Located): void {
    const id = loc.agent.id
    this.timers.delete(id)
    const now = Date.now()
    this.sweepResets() // 초기화 로그는 계정 단위로 sweepResets가 한 번만 기록
    this.notify.snapshot()

    // 재전환 없이 재개만: 활성 계정이 아직 한도면 그 계정 초기화 시각까지 다시 대기한다.
    const provider = this.providerOf(loc.agent)
    const active = this.accountsOf(provider)?.active()
    if (active && isLimited(active, now) && active.limitedUntil !== undefined) {
      this.waitFor(loc, active.limitedUntil)
      return
    }
    const out = this.unsent.get(id) ?? { text: this.store.data.settings.resumeMessage, attachments: [] }
    this.unsent.delete(id)
    this.item(loc, 'system', `한도가 초기화되어 작업을 재개합니다\n${out.text}`)
    void this.dispatch(loc, out)
  }

  // ---------- Codex·Antigravity ----------

  /** Codex 계정 폴더에 thread 기록(rollout)이 있도록 준비한다(Claude의 prepareSession과 같은 규칙) */
  private prepareCodexSession(loc: Located, account: Account): void {
    this.prepareStoredSession(loc, account, this.codexAccounts, hasCodexSession, transferCodexSession)
  }

  /** Antigravity 계정 폴더에 대화 기록이 있도록 준비한다 */
  private prepareAgySession(loc: Located, account: Account): void {
    this.prepareStoredSession(loc, account, this.antigravityAccounts, hasAgySession, transferAgySession)
  }

  private prepareStoredSession(loc: Located, account: Account, accounts: AccountService | undefined, has: (id: string, home: string) => boolean, transfer: (id: string, from: string, to: string) => boolean): void {
    const threadId = loc.agent.sessionId
    if (!threadId || !accounts) return
    const plan = planTranscript({
      targetId: account.id,
      lastUsedId: loc.agent.lastAccountId,
      accountIds: accounts.list().map((a) => a.id),
      has: (id) => {
        const a = accounts.get(id)
        return !!a && has(threadId, a.configDir)
      }
    })
    if (plan.type === 'copy') {
      const from = accounts.get(plan.fromId)
      if (from && transfer(threadId, from.configDir, account.configDir)) return
    }
    if (plan.type === 'missing' || plan.type === 'copy') {
      this.item(loc, 'system', '이전 대화 기록을 이 계정으로 옮기지 못해 대화 문맥이 이어지지 않을 수 있습니다.')
    }
  }

  /** codex app-server 연결을 열고 thread를 시작(또는 이어서)한다 */
  private startCodexSession(loc: Located, account: Account): boolean {
    const { agent, project } = loc
    const accounts = this.codexAccounts
    if (!accounts) return false
    this.prepareCodexSession(loc, account)
    agent.lastAccountId = account.id
    const rpc = this.connectCodex(accounts.envFor(account) as NodeJS.ProcessEnv, project)
    const q = new CodexQuery(
      rpc,
      { cwd: project, resumeThreadId: agent.sessionId, model: agent.modelSetting, effort: agent.effortSetting, permission: agent.permissionSetting, name: agent.name, mcpUrl: () => this.hub.urlFor(agent.id) },
      {
        approval: (tool, input, o) => this.approvals.request(agent.id, tool, input, o),
        question: (input) => this.questions.request(agent.id, input)
      }
    )
    const awaiting = new AwaitingTracker((waiting) => this.setAwaiting(agent.id, waiting))
    const session: Session = { provider: 'codex', account, q, codex: q, input: new InputStream<SDKUserMessage>(), proc: { pid: rpc.pid }, busy: false, interrupted: false, closing: false, dirs: new Set() }
    this.sessions.set(agent.id, session)
    this.store.save()
    void q.start(CLIENT_VERSION).catch((e: Error) => {
      if (this.sessions.get(agent.id) !== session) return
      session.closing = true
      this.sessions.delete(agent.id)
      this.item(loc, 'system', `Codex를 시작하지 못했습니다: ${e.message}`)
      this.setStatus(agent.id, 'error')
      this.closeCodex(session)
    })
    void this.pump(loc, session, awaiting)
    return true
  }

  /** agy acp 연결을 열고 세션을 시작(또는 이어서)한다 */
  private startAgySession(loc: Located, account: Account): boolean {
    const { agent, project } = loc
    if (!this.antigravityAccounts) return false
    this.prepareAgySession(loc, account)
    agent.lastAccountId = account.id
    const rpc = this.connectAgy(account, project)
    // 화면에 보인 값(agySelection)을 그대로 적용한다
    const sel = agySelection(agent, this.antigravityModels)
    const q = new AntigravityQuery(
      rpc,
      { cwd: project, brainDir: path.join(account.configDir, '.gemini', 'antigravity-cli', 'brain'), resumeSessionId: agent.sessionId, model: sel.model, effort: sel.effort, permission: agent.permissionSetting, mcpUrl: () => this.hub.urlFor(agent.id) },
      { approval: (tool, input, o) => this.approvals.request(agent.id, tool, input, o) }
    )
    const awaiting = new AwaitingTracker((waiting) => this.setAwaiting(agent.id, waiting))
    const session: Session = { provider: 'antigravity', account, q, agy: q, input: new InputStream<SDKUserMessage>(), proc: { pid: rpc.pid }, busy: false, interrupted: false, closing: false, dirs: new Set() }
    this.sessions.set(agent.id, session)
    this.store.save()
    // 출력 스트림은 세션이 열린 뒤에 읽는다(이벤트는 그동안 쌓인다). 시작 실패(agy 없음 등)가 '프로세스 종료' 처리보다 먼저 오류로 표시되게 한다
    void q.start(CLIENT_VERSION).then(
      () => void this.pump(loc, session, awaiting),
      (e: Error) => {
        if (this.sessions.get(agent.id) !== session) return
        session.closing = true
        this.sessions.delete(agent.id)
        const text = `Antigravity를 시작하지 못했습니다: ${e.message}`
        const last = loc.agent.items.at(-1) // 앱을 켤 때마다 같은 오류가 쌓이지 않게 한다
        if (last?.kind !== 'system' || last.text !== text) this.item(loc, 'system', text)
        this.setStatus(agent.id, 'error')
        this.closeCodex(session)
      }
    )
    return true
  }

  private closeCodex(s: Session): void {
    try {
      s.q.close()
    } catch {
      /* 무시 */
    }
    killTree(s.proc.pid)
  }

  /** 한도에 도달한 Codex·Antigravity 계정의 초기화 시각(ms). 한도 조회로 가장 늦게 풀리는 가득 찬 구간을 찾고, 모르면 undefined */
  private async limitResetsAt(provider: Provider, accounts: AccountService, id: string): Promise<number | undefined> {
    await accounts.fetchUsage(id).catch(() => undefined)
    const usage = accounts.get(id)?.usage
    const now = Date.now()
    return provider === 'antigravity' ? agyRejectedResetsAt(usage, now) : codexRejectedResetsAt(usage, now)
  }

  /**
   * Antigravity는 사용량을 알려 주는 알림이 없어 턴이 끝날 때 조회한다(60초에 한 번까지).
   * 턴이 실패했으면 한도 오류가 문구로 알려지지 않은 경우를 위해 반드시 조회해, 가득 찬 구간이 있으면 한도로 보고 초기화 시각을 돌려준다.
   */
  private async agyAfterTurn(accounts: AccountService, id: string, failed: boolean): Promise<number | undefined> {
    const now = Date.now()
    if (!failed && now - (this.agyUsageAt.get(id) ?? 0) < 60_000) return undefined
    this.agyUsageAt.set(id, now)
    await accounts.fetchUsage(id).catch(() => undefined)
    this.notify.snapshot()
    return failed ? agyRejectedResetsAt(accounts.get(id)?.usage, Date.now()) : undefined
  }

  /** Codex 도구 항목 하나의 시작을 파일 추적기에 알린다. 파일 변경(apply_patch)은 파일마다 쓰기 도구처럼 알린다 */
  private codexToolStart(loc: Located, ev: Extract<AgentEvent, { kind: 'tool' }>): void {
    if (!ev.id) return
    const subId = ev.sub ? this.subs.subIdOf(ev.sub) : undefined
    const calls: { tool: string; input: unknown; id: string }[] = [{ tool: ev.name, input: ev.input, id: ev.id }]
    if (ev.name === 'apply_patch') {
      const changes = (ev.input as { changes?: { path?: string; kind?: string }[] } | undefined)?.changes ?? []
      changes.forEach((c, i) => {
        if (c.path && c.kind !== 'delete') calls.push({ tool: c.kind === 'add' ? 'Write' : 'Edit', input: { file_path: c.path }, id: `${ev.id}#${i}` })
      })
    }
    this.codexTools.set(ev.id, calls.map((c) => c.id))
    for (const c of calls) this.files.onToolStart(loc.project, loc.agent, c.tool, c.input, c.id, subId)
  }

  private codexToolEnd(itemId: string, ok: boolean): void {
    for (const id of this.codexTools.get(itemId) ?? []) this.files.onToolEnd(id, ok)
    this.codexTools.delete(itemId)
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

  private setStatus(agentId: string, status: AgentStatus): void {
    this.store.runtime.set(agentId, { status })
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

  private item(loc: Located, kind: ChatItem['kind'], text: string, tool?: string, files?: string[], images?: string[], from?: string, input?: unknown, fromProvider?: Provider, fullImages?: string[]): void {
    const item = this.store.addItem(loc.agent, kind, text, tool, files, images, from, input, fromProvider, fullImages)
    this.notify.push({ type: 'item', agentId: loc.agent.id, item })
  }
}
