import { randomUUID } from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import { applyOrder } from '../core/agentOrder'
import { promptSender } from '../core/promptSender'
import { permissionModesOf } from '../shared/providers'
import { AVATAR_COLORS, type Account, type Actor, type AgentMeta, type AgentPatch, type AntigravityModelInfo, type ApprovalDecision, type Attachment, type ChatItem, type ClaudeModelInfo, type CodexModelInfo, type CommandInfo, type Provider, type QuestionAnswer } from '../shared/types'
import type { AccountService } from './accountService'
import { assertAllowed, permissionOf } from './agents/common'
import { MessageRelay } from './agents/relay'
import { SessionRunner } from './agents/runner'
import { AgentState, type Notify } from './agents/state'
import type { AgentHost, Located, Outgoing, ProviderAdapter } from './agents/types'
import type { AntigravityAccountService } from './antigravity/accountService'
import { AntigravityAdapter } from './antigravity/adapter'
import { ApprovalQueue } from './approvals'
import { McpHub, type BridgeTools, type RelayResult } from './bridge'
import { Delegator } from './delegate/service'
import { cliFiles } from './cliFiles'
import { ClaudeAdapter } from './claude/adapter'
import { CodexAdapter } from './codex/adapter'
import { CodexRpc, spawnCodexTransport } from './codex/rpc'
import type { FileService } from './fileService'
import { savedImagePath } from './imageGeneration'
import { QuestionQueue } from './questions'
import type { AgentRecord, Store } from './store'
import { SubagentTracker } from './subagentTracker'

export { MAX_RELAYS } from './agents/relay'

const START_STAGGER_MS = 150

/**
 * 에이전트의 공개 창구: 조회, 생성·이름·설정 변경·삭제, 메시지 보내기. 부품을 조립하고 나머지는 맡긴다.
 * 세션 수명·턴은 agents/runner, 출력 처리는 agents/stream, 한도는 agents/limits, 에이전트 간 메시지는 agents/relay,
 * AI별 차이는 어댑터(claude/, codex/, antigravity/의 adapter.ts)에 있다.
 */
export class AgentManager {
  /** Codex가 알려 준 생성 이미지 경로(savedPath). 작업 폴더 밖이라도 이 경로 한 파일만 읽을 수 있다 */
  private generatedImages = new Set<string>()

  private state: AgentState
  /** 서브에이전트 목록·대화(런타임 전용) */
  private subs: SubagentTracker
  /** 도구 사용 승인 요청 대기열(canUseTool)과 질문 도구(AskUserQuestion) 대기열. 대기 중이면 에이전트 표시를 '대기 중'으로 바꾼다 */
  private approvals: ApprovalQueue
  private questions: QuestionQueue
  private messages: MessageRelay
  private runner: SessionRunner
  private claude: ClaudeAdapter
  private codex: CodexAdapter
  private antigravity: AntigravityAdapter
  /** 앱 MCP 도구(send_to_agent 등)의 동작. 세 AI의 도구 서버가 함께 쓴다 */
  private tools: BridgeTools
  private delegator: Delegator

  constructor(
    private store: Store,
    accounts: AccountService,
    private files: FileService,
    private notify: Notify,
    /** Codex 계정. 없으면 Codex 에이전트는 시작하지 않는다 */
    codexAccounts?: AccountService,
    /** codex app-server 연결을 연다(테스트는 가짜 서버로 바꾼다) */
    connectCodex: (env: NodeJS.ProcessEnv, cwd: string) => CodexRpc = (env, cwd) => new CodexRpc(spawnCodexTransport(env, cwd)),
    /** Codex 에이전트에 에이전트 간 메시지 도구(MCP)의 주소를 주는 로컬 서버(테스트는 가짜로 바꾼다) */
    private hub: Pick<McpHub, 'urlFor' | 'forget' | 'close'> = new McpHub({
      relay: (from, to, message) => this.tools.relay(from, to, message),
      list: (from) => this.tools.list(from),
      run: (from, args, call) => this.tools.run(from, args, call),
      wait: (from, session, call) => this.tools.wait(from, session, call)
    }),
    /** Antigravity 계정. 없으면 Antigravity 에이전트는 시작하지 않는다 */
    antigravityAccounts?: AccountService,
    /** agy acp 연결을 연다(테스트는 가짜 서버로 바꾼다) */
    connectAgy: (account: Account, cwd: string, extraArgs?: string[]) => CodexRpc = (account, cwd, extraArgs) => (antigravityAccounts as AntigravityAccountService).connect(account, cwd, extraArgs)
  ) {
    this.state = new AgentState(store, notify)
    const agyHomes = (): string[] => [os.homedir(), ...(store.data.antigravityAccounts ?? []).map((a) => a.configDir)]
    this.subs = new SubagentTracker(notify, (id) => { const a = store.findAgent(id)?.agent; return a ? this.state.providerOf(a) : 'claude' }, cliFiles(agyHomes))
    const onWaiting = (id: string): void => {
      this.state.setAwaiting(id, this.approvals.list(id).length > 0 || this.questions.list(id).length > 0)
      notify.snapshot()
    }
    this.approvals = new ApprovalQueue(onWaiting)
    this.questions = new QuestionQueue(
      onWaiting,
      // 사용자가 고른 답(또는 건너뛰기)을 사용자 말풍선으로 남긴다. 서브에이전트가 한 질문이면 그 서브 대화에 남긴다
      (id, text, sub) => {
        if (sub && this.subs.list(id).some((x) => x.id === sub)) this.subs.userItem(sub, text)
        else this.state.item(this.state.locate(id), 'user', text)
      },
      // 질문 내용을 에이전트 말풍선으로 남긴다(답 말풍선보다 먼저)
      (id, text, sub) => {
        if (sub && this.subs.list(id).some((x) => x.id === sub)) this.subs.agentItem(sub, text)
        else this.state.item(this.state.locate(id), 'assistant', text)
      }
    )
    this.messages = new MessageRelay(this.state, (loc, out) => this.runner.deliver(loc, out))
    this.tools = {
      // 도구로 부른 서브의 메시지 도구는 내장 서브처럼 메인 에이전트 이름으로 동작한다
      relay: (from, to, message) => this.relay(this.delegator.ownerOf(from), to, message),
      list: (from) => this.listAgents(this.delegator.ownerOf(from)),
      run: (from, args, call) => this.delegator.run(from, args, call),
      wait: (from, session, call) => this.delegator.wait(from, session, call)
    }
    const onImage = (file: string): void => void this.generatedImages.add(file)
    this.delegator = new Delegator({
      store,
      state: this.state,
      notify,
      subs: this.subs,
      approvals: this.approvals,
      questions: this.questions,
      files,
      tools: this.tools,
      mcpUrl: (id) => this.hub.urlFor(id),
      forgetMcp: (id) => this.hub.forget(id),
      accountsOf: (provider) => ({ claude: accounts, codex: codexAccounts, antigravity: antigravityAccounts })[provider],
      appliedPermission: (id) => {
        const s = this.runner.sessions.get(id)
        const a = store.findAgent(id)?.agent
        return s && a ? this.adapterOf(a).appliedPermission(s) : undefined
      },
      createAdapter: (provider, runHost) => {
        if (provider === 'claude') return Object.assign(new ClaudeAdapter(runHost, accounts), { models: this.claude.models })
        if (provider === 'codex') return Object.assign(new CodexAdapter(runHost, codexAccounts, connectCodex), { models: this.codex.models })
        return Object.assign(new AntigravityAdapter(runHost, antigravityAccounts, connectAgy), { models: this.antigravity.models, guardRun: true })
      },
      models: () => ({ claude: this.claude.models, codex: this.codex.models, antigravity: this.antigravity.models }),
      onImage
    })
    const host: AgentHost = {
      state: this.state,
      files,
      subs: this.subs,
      approvals: this.approvals,
      questions: this.questions,
      tools: this.tools,
      noteRunCall: (toolUseId, subId, mode) => this.delegator.noteCall(toolUseId, subId, mode),
      permissionChanged: (id) => this.delegator.permissionChanged(id),
      mcpUrl: (id) => this.hub.urlFor(id),
      sessionOf: (id) => this.runner.sessions.get(id),
      update: (id, patch) => this.update(id, patch),
      snapshot: () => notify.snapshot()
    }
    this.claude = new ClaudeAdapter(host, accounts)
    this.codex = new CodexAdapter(host, codexAccounts, connectCodex)
    this.antigravity = new AntigravityAdapter(host, antigravityAccounts, connectAgy)
    this.runner = new SessionRunner({
      state: this.state,
      notify,
      files,
      subs: this.subs,
      approvals: this.approvals,
      questions: this.questions,
      adapterOf: (agent) => this.adapterOf(agent),
      services: [accounts, codexAccounts, antigravityAccounts].filter((s): s is AccountService => !!s),
      noteSender: (id, from) => this.messages.noteSender(id, from),
      onImage,
      onStopped: (id) => this.delegator.stopFor(id)
    })
  }

  private adapterOf(agent: AgentRecord): ProviderAdapter {
    return this[this.state.providerOf(agent)]
  }

  // ---------- 모델 목록·슬래시 메뉴(AI별) ----------

  claudeModelList(): ClaudeModelInfo[] {
    return this.claude.models
  }

  setCodexModels(models: CodexModelInfo[]): void {
    this.codex.models = models
    this.notify.snapshot()
  }

  setAntigravityModels(models: AntigravityModelInfo[]): void {
    this.antigravity.models = models
    this.notify.snapshot()
  }

  codexCommands(agentId: string): Promise<CommandInfo[]> {
    return this.codex.commands(agentId)
  }

  agyCommands(agentId: string): CommandInfo[] {
    return this.antigravity.commands(agentId)
  }

  // ---------- 조회 ----------

  metas(project: string): AgentMeta[] {
    return this.store.agentsOf(project).map((a) => {
      const rt = this.store.runtime.get(a.id)
      const { model, effort } = this.adapterOf(a).selection(a)
      return {
        id: a.id,
        name: a.name,
        provider: this.state.providerOf(a),
        subagents: this.subs.list(a.id),
        status: rt?.status ?? 'idle',
        awaiting: rt?.awaiting || undefined,
        model: a.model,
        effort: a.effort,
        avatarFg: a.avatarFg,
        avatarBg: a.avatarBg,
        contextPercent: a.contextPercent,
        contextMax: a.contextMax,
        modelSetting: model,
        effortSetting: effort,
        permissionSetting: permissionOf(a),
        approvals: this.approvals.list(a.id),
        questions: this.questions.list(a.id)
      }
    })
  }

  items(agentId: string): ChatItem[] {
    return this.subs.items(agentId) ?? this.store.findAgent(agentId)?.agent.items ?? []
  }

  /** 감시기 변경의 주체 추정용: 턴이 실행 중이거나, 턴이 끝났어도 백그라운드 서브에이전트가 살아 있는 에이전트(백그라운드 셸만 있으면 아님) */
  runningAgents(project: string): Actor[] {
    return this.store.agentsOf(project).filter((a) => this.runner.isWorking(a.id)).map((a) => ({ agentName: a.name, agentId: a.id }))
  }

  /** 감시기 변경의 주체 추정용: 지금 실행 중인 서브에이전트(부모 에이전트와 함께) */
  runningSubagents(project: string): Actor[] {
    return this.store.agentsOf(project).flatMap((a) => this.subs.list(a.id).filter((s) => s.status === 'running').map((s) => ({ agentName: a.name, agentId: a.id, sub: promptSender(s, '서브에이전트') })))
  }

  /** 서브에이전트 표시 이름(목록과 같은 규칙) */
  subagentName(agentId: string, subId: string): string | undefined {
    const s = this.subs.list(agentId).find((x) => x.id === subId)
    return s && promptSender(s, '서브에이전트')
  }

  /** 이미지 생성 카드가 가리키는 파일을 data URL로. 카드에 기록된 savedPath가 아니면 읽지 않는다 */
  async readGeneratedImage(file: string): Promise<string | undefined> {
    if (typeof file !== 'string' || !path.isAbsolute(file)) return undefined
    const key = path.resolve(file)
    const known = this.generatedImages.has(key) || Object.values(this.store.data.agents).some((list) => list.some((a) => a.items.some((i) => savedImagePath(i) === key)))
    return known ? this.files.readImageFile(key) : undefined
  }

  // ---------- 에이전트 관리 ----------

  create(project: string, name: string, provider: Provider = 'claude'): string {
    const list = this.store.agentsOf(project)
    const agent: AgentRecord = { id: randomUUID(), name: name.trim() || `에이전트 ${list.length + 1}`, provider, items: [] }
    list.push(agent)
    this.state.saved()
    this.runner.start({ project, agent })
    return agent.id
  }

  rename(agentId: string, name: string): void {
    const { agent } = this.state.locate(agentId)
    const trimmed = name.trim()
    if (!trimmed) throw new Error('에이전트 이름을 입력하세요.')
    this.state.setName(agent, trimmed)
  }

  /** 주어진 id 순서로 에이전트 순서를 바꾼다(목록에 없는 에이전트는 뒤에 그대로 둔다). 서브에이전트는 부모를 따른다. */
  reorder(project: string, ids: string[]): void {
    const list = this.store.agentsOf(project)
    list.splice(0, list.length, ...applyOrder(list, ids))
    this.state.saved()
  }

  /** 배지 색/모델/추론 강도/권한 변경. 실행 중인 세션에도 알린다(적용 시점은 어댑터의 applySettings) */
  update(agentId: string, patch: AgentPatch): void {
    const loc = this.state.locate(agentId)
    const { agent } = loc
    const adapter = this.adapterOf(agent)
    assertAllowed(patch.avatarFg, AVATAR_COLORS, '글자색')
    assertAllowed(patch.avatarBg, AVATAR_COLORS, '배경색')
    patch = adapter.checkPatch(agent, patch)
    assertAllowed(patch.permission, permissionModesOf(adapter.provider).map((p) => p.id), '권한 모드')
    const apply = (key: 'avatarFg' | 'avatarBg' | 'modelSetting' | 'effortSetting' | 'permissionSetting', value: string | null | undefined): void => {
      if (value === undefined) return
      if (value === null) delete agent[key]
      else agent[key] = value
    }
    apply('avatarFg', patch.avatarFg)
    apply('avatarBg', patch.avatarBg)
    apply('modelSetting', patch.model)
    apply('effortSetting', patch.effort)
    apply('permissionSetting', patch.permission)
    const s = this.runner.sessions.get(agentId)
    if (s) adapter.applySettings(loc, s, patch)
    if (patch.permission !== undefined) this.delegator.permissionChanged(agentId)
    this.state.saved()
  }

  /** 실행 중이어도 즉시 제거한다: 진행 중인 실행을 중단하고 타이머를 해제한 뒤 목록에서 지운다. */
  delete(agentId: string): void {
    const loc = this.state.locate(agentId)
    this.stop(agentId)
    this.runner.close(agentId)
    this.delegator.forget(agentId)
    const list = this.store.agentsOf(loc.project)
    list.splice(list.indexOf(loc.agent), 1)
    this.store.runtime.delete(agentId)
    this.subs.clearSubagents(agentId)
    this.hub.forget(agentId)
    this.state.saved()
  }

  /** 도구 승인 요청에 응답한다 */
  answerApproval(agentId: string, requestId: string, decision: ApprovalDecision): void {
    this.state.locate(agentId)
    this.approvals.answer(agentId, requestId, decision)
  }

  /** 질문 도구 요청에 응답한다(null=건너뛰기) */
  answerQuestion(agentId: string, requestId: string, answer: QuestionAnswer): void {
    this.state.locate(agentId)
    this.questions.answer(agentId, requestId, answer)
  }

  /** limitedUntil이 지난 계정을 해제하고 다음 초기화 시각에 타이머를 건다. 앱 시작 때도 호출한다 */
  sweepResets(): void {
    this.runner.limits.sweepResets()
  }

  // ---------- 상시 프로세스 수명 ----------

  /** 앱 시작 시: 모든 프로젝트의 모든 에이전트 프로세스를 시작한다(부하 분산을 위해 조금씩 간격을 둔다). */
  async startAll(): Promise<void> {
    for (const project of this.store.data.projects) {
      for (const agent of [...this.store.agentsOf(project)]) {
        if (this.runner.start({ project, agent })) await new Promise((r) => setTimeout(r, START_STAGGER_MS))
      }
    }
  }

  /** 프로젝트를 추가했을 때: 그 프로젝트의 에이전트를 모두 시작 */
  startProject(project: string): void {
    for (const agent of this.store.agentsOf(project)) this.runner.start({ project, agent })
  }

  /** 프로젝트를 제거할 때: 그 프로젝트의 에이전트 프로세스를 모두 종료 */
  stopProject(project: string): void {
    for (const a of this.store.agentsOf(project)) {
      this.stop(a.id)
      this.runner.close(a.id)
      this.delegator.forget(a.id)
      this.subs.clearSubagents(a.id)
    }
  }

  /** 수동 계정 전환 시: 그 제공자의 모든 에이전트를 새로 시작한다(다른 제공자는 그대로). 작업 중이던 에이전트는 중단된다. */
  restartAll(provider: Provider = 'claude'): void {
    this.delegator.stopProvider(provider)
    for (const project of this.store.data.projects) {
      for (const agent of this.store.agentsOf(project)) {
        if (this.state.providerOf(agent) === provider) this.runner.restart({ project, agent })
      }
    }
  }

  /** 앱 종료 시 실행 중인 세션과 타이머를 정리 */
  shutdown(): void {
    this.delegator.shutdown()
    this.hub.close()
    this.runner.shutdown()
  }

  // ---------- 메시지 전송 / 중단 ----------

  /** 메시지를 에이전트 프로세스에 보내고 바로 반환한다(진행 상황은 이벤트로 전달). */
  send(agentId: string, text: string, attachments: Attachment[] = []): void {
    const loc = this.state.locate(agentId)
    const prompt = text.trim()
    if (!prompt && attachments.length === 0) return
    const s = this.runner.sessions.get(agentId)
    const busy = s?.busy === true
    const isClear = prompt === '/clear' && attachments.length === 0
    if (busy && isClear) throw new Error('작업 중에는 /clear를 사용할 수 없습니다. 먼저 중단하세요.')
    this.messages.resetCount()
    this.runner.limits.cancelTimer(agentId)
    if (isClear) {
      this.clear(loc)
      return
    }
    if (attachments.length === 0 && this.adapterOf(loc.agent).handleCommand?.(loc, prompt, busy)) return
    const files = attachments.filter((a) => !a.thumb).map((a) => a.name)
    const shown = attachments.filter((a) => !!a.thumb)
    const images = shown.map((a) => a.thumb as string)
    this.state.item(loc, 'user', prompt, {
      files: files.length > 0 ? files : undefined,
      images: images.length > 0 ? images : undefined,
      // 확대 보기용 큰 사본: 하나라도 있으면 images와 같은 길이로 저장(없는 칸은 빈 문자열)
      fullImages: shown.some((a) => a.full) ? shown.map((a) => a.full ?? '') : undefined
    })
    const out: Outgoing = { text: prompt, attachments: attachments.map(({ thumb: _t, full: _f, ...a }) => a) }
    if (busy || s?.interrupted) this.runner.enqueue(agentId, out)
    else void this.runner.dispatch(loc, out)
  }

  relay(fromId: string, toName: string, message: string): RelayResult {
    return this.messages.send(fromId, toName, message)
  }

  listAgents(fromId: string): RelayResult {
    return this.messages.list(fromId)
  }

  /** /clear: 화면의 대화 내역을 비우고 세션도 끊는다(프로세스를 새 세션으로 다시 연다). */
  private clear(loc: Located): void {
    const { agent } = loc
    agent.items = []
    delete agent.lastAccountId
    delete agent.contextPercent
    this.store.save()
    this.delegator.forget(agent.id) // 도구로 부른 세션도 이어 쓰지 못한다
    this.subs.clearSubagents(agent.id)
    this.runner.restart(loc, true)
    this.notify.push({ type: 'cleared', agentId: agent.id })
  }

  /** 진행 중인 작업만 중단한다(프로세스는 유지). */
  stop(agentId: string): void {
    this.runner.stop(agentId)
  }
}
