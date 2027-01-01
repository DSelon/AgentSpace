import { randomUUID } from 'node:crypto'
import type { AgentEvent } from '../core/sdkMessages'
import { cliOutputText, type AgentCliCall } from '../core/agentCli'
import { cliOutcomes, type CliOutcome } from '../core/cliRuns'
import type { CliFiles } from './cliFiles'
import { promptSender } from '../core/promptSender'
import { sendCard } from '../core/sendCard'
import { sentBody } from '../core/toolDetail'
import { PROVIDER_LABEL } from '../shared/providers'
import type { ChatItem, Provider, PushEvent, SubagentMeta } from '../shared/types'

const MAX_SUB_ITEMS = 500
/** 받을 서브가 아직 시작되지 않은 SendMessage 지시를 보관하는 최대 수(오래된 것부터 버린다) */
const MAX_SENDS = 50

/** 셸 도구가 부른 CLI 하나. parentId: 부른 쪽이 서브면 그 id */
interface CliRun {
  agentId: string
  subId: string
  parentId?: string
  call: AgentCliCall
  /** 서브 대화에 처음 넣은 지시 */
  instruction: string
  /** 부른 쪽 이름(서브 이름 또는 에이전트 이름) */
  caller: string
  /** 백그라운드로 넘긴 작업(끝날 때까지 작업 중) */
  taskId?: string
}

/** 메인 에이전트가 받는 보고: 메인 대화에 peer 말풍선으로 보인다(서브가 받는 것은 여기서 그 서브 대화에 넣는다) */
export interface CliReport {
  text: string
  from: string
  fromProvider: Provider
}

/**
 * 에이전트별 서브에이전트 목록과 서브에이전트 대화(런타임 전용, 저장하지 않는다).
 * 상시 프로세스 출력의 서브에이전트 이벤트·parent_tool_use_id 메시지를 서브에이전트에 귀속하고, 바뀌면 notify로 알린다.
 */
export class SubagentTracker {
  /** 에이전트별 서브에이전트(런타임 전용. setStatus가 runtime을 덮어쓰므로 따로 둔다) */
  private subagents = new Map<string, SubagentMeta[]>()
  /** 서브에이전트 대화(런타임 전용, 서브에이전트 id별). 저장하지 않으며 새 실행/삭제 때 부모 목록과 함께 지운다 */
  private subItems = new Map<string, ChatItem[]>()
  /** 서브에이전트를 띄운 도구 호출 id(task_started.tool_use_id, 메시지의 agent_id로 배운 parent_tool_use_id) -> 서브에이전트 id. 메시지의 parent_tool_use_id로 귀속한다 */
  private subByTool = new Map<string, string>()
  /** 서브에이전트가 아직 시작되지 않은 Agent 호출의 지시(도구 호출 id → 지시) */
  private agentPrompts = new Map<string, { text: string; from: string }>()
  /** 받는 서브가 끝났거나 아직 모르는 SendMessage 지시(받는 서브 id로 보관). 그 서브가 시작·재개되면 대화에 넣고, 호출(tool)이 오류로 끝나면 버린다 */
  private sends: { agentId: string; tool: string; to: string; text: string; from: string }[] = []
  /**
   * 새 턴이 지운 끝난 서브의 도구 호출 id -> 지운 서브(메타 사본). 같은 task_id가 SendMessage로 재개될 때 재개 task_started의 tool_use_id가
   * 없거나 새 id여도, 메시지는 원래 Agent 호출 id(parent_tool_use_id)로 올 수 있어 그 연결·모델을 되살리는 데 쓴다.
   */
  private retired = new Map<string, { agentId: string; meta: SubagentMeta }>()

  /** 서브에이전트 id -> 그 서브를 띄운 에이전트의 제공자(말풍선 보낸 쪽 아이콘). 서브와 상위는 같은 제공자다 */
  private providers = new Map<string, Provider>()
  /** 서브에이전트 id -> 도구 호출(SendMessage·Agent)로 이미 말풍선을 만든 메시지 본문. 같은 메시지가 수신 쪽 origin.peer로 또 돌아오면 한 번만 보인다 */
  private echoes = new Map<string, string[]>()

  /** 마지막 지시 뒤에 보고를 이미 전달한 Claude 내장 서브(handback_report와 답변, 두 경로 중 하나만) */
  private reported = new Set<string>()

  /** 서브에이전트 id -> 마지막에 쓴 답(뒤에 도구·메시지가 없을 때). 전송 카드와 겹쳐 줄을 넣지 않아도 남는다 */
  private finals = new Map<string, string>()
  /** 답변 줄 하나를 이미 대신한 전송 카드(카드 하나는 답 하나만) */
  private absorbed = new WeakSet<ChatItem>()

  /** 셸의 CLI로 부른 다른 AI: 도구 호출 id -> 그 명령의 호출별 서브 */
  private clis = new Map<string, CliRun[]>()

  /**
   * 도구(run_subagent)로 부른 서브: 실행 id(=서브 id) -> 부른 메인 에이전트 id. 그 실행의 출력은 실행 id를 에이전트 id로 넘기며,
   * 목록은 메인 에이전트 것을 쓰고 상위가 없는 것은 그 실행 서브의 자식이 된다
   */
  private runOwners = new Map<string, string>()
  /** 지금 실행 중인 실행 id. 이 서브와 그 아래는 호출자의 턴이 끝나거나 새로 시작해도 건드리지 않는다 */
  private live = new Set<string>()

  constructor(
    private notify: { snapshot(): void; push(e: PushEvent): void },
    private providerOf: (agentId: string) => Provider = () => 'claude',
    private files: CliFiles = { agyLog: () => undefined, savedOutput: () => undefined }
  ) {}

  /** 서브 대화에 넣을 peer가 방금 도구 호출로 만든 말풍선의 되돌아온 사본이면 true(한 번만 소비한다) */
  isEcho(toolUseId: string, text: string): boolean {
    const id = this.subByTool.get(toolUseId)
    const seen = id ? this.echoes.get(id) : undefined
    const at = seen?.indexOf(text.trim()) ?? -1
    if (!seen || at < 0) return false
    seen.splice(at, 1)
    return true
  }

  /** 그 서브 대화의 마지막 줄이 같은 본문의 peer이면 true(같은 보고가 task_notification과 tool_result로 두 번 오는 경우) */
  endsWithPeer(toolUseId: string, text: string): boolean {
    const id = this.subByTool.get(toolUseId)
    const last = id ? this.subItems.get(id)?.at(-1) : undefined
    return last?.kind === 'peer' && last.text === text
  }

  /** 에이전트의 서브에이전트 목록(없으면 빈 목록). 실행 id면 부른 메인 에이전트의 목록 */
  list(agentId: string): SubagentMeta[] {
    return this.subagents.get(this.owner(agentId)) ?? []
  }

  private owner(agentId: string): string {
    return this.runOwners.get(agentId) ?? agentId
  }

  private rootOf(agentId: string): string | undefined {
    return this.runOwners.has(agentId) ? agentId : undefined
  }

  /** 상위 서브(없으면 에이전트)의 AI. 말풍선의 보낸 쪽 아이콘과 보고 규칙의 기준 */
  private senderAi(owner: string, parentId: string | undefined): Provider {
    return this.list(owner).find((s) => s.id === parentId)?.provider ?? this.providerOf(owner)
  }

  private underLive(list: SubagentMeta[], sub: SubagentMeta): boolean {
    for (let s: SubagentMeta | undefined = sub; s; s = list.find((x) => x.id === s!.parentId)) if (this.live.has(s.id)) return true
    return false
  }

  // ---------- 도구로 부른 서브(main/delegate) ----------

  /** 실행 서브를 만들고(이어 쓰면 같은 서브를 작업 중으로) 호출자의 지시를 보인다 */
  startRun(agentId: string, meta: SubagentMeta, prompt: string, caller: string): void {
    const owner = this.owner(agentId)
    const list = this.subagents.get(owner) ?? []
    const known = list.find((s) => s.id === meta.id)
    if (known) Object.assign(known, meta)
    else list.push({ ...meta })
    this.subagents.set(owner, list)
    this.runOwners.set(meta.id, owner)
    this.live.add(meta.id)
    this.providers.set(meta.id, this.senderAi(owner, meta.parentId))
    this.addItem(meta.id, 'peer', prompt, undefined, undefined, caller)
    this.notify.snapshot()
  }

  /** 실행 서브 자신의 대화에 한 줄. fromProvider: 받은 메시지의 보낸 AI */
  runItem(runId: string, kind: ChatItem['kind'], text: string, extra: { tool?: string; input?: unknown; from?: string; fromProvider?: Provider; callId?: string } = {}): void {
    this.addItem(runId, kind, text, extra.tool, extra.input, extra.from, false, extra.callId, extra.fromProvider)
  }

  runCard(runId: string, callId: string, text: string, tool: string, input: unknown): void {
    this.updateCard(runId, callId, text, tool, input)
  }

  /** 실행이 끝남: 서브 상태를 바꾸고 그 아래에 남은 작업 중 서브는 중지 */
  endRun(runId: string, status: 'completed' | 'failed' | 'stopped'): void {
    this.live.delete(runId)
    const owner = this.owner(runId)
    const list = this.list(owner)
    const under = (s: SubagentMeta): boolean => {
      for (let p = list.find((x) => x.id === s.parentId); p; p = list.find((x) => x.id === p!.parentId)) if (p.id === runId) return true
      return false
    }
    for (const s of list) {
      if (s.id === runId) s.status = status
      else if (s.status === 'running' && under(s) && !this.underLive(list, s)) s.status = 'stopped'
    }
    this.notify.snapshot()
  }

  /** 실행의 답을 호출자에게 보고한다(서브 창의 전송 카드 + 호출자 대화의 peer). 호출자가 메인이면 메인 대화에 넣을 내용을 돌려준다 */
  reportRun(runId: string, provider: Provider, caller: string, text: string): CliReport | undefined {
    const owner = this.owner(runId)
    const parentId = this.list(owner).find((s) => s.id === runId)?.parentId
    return this.report({ agentId: owner, subId: runId, parentId, provider, caller }, text)
  }

  /** 아직 도는 실행과 그 아래 서브의 id들(호출자의 파일 작업 표시를 남길 대상) */
  liveRuns(): ReadonlySet<string> {
    return new Set([...this.subagents.values()].flatMap((list) => list.filter((s) => this.underLive(list, s)).map((s) => s.id)))
  }

  /** 서브에이전트 대화. 서브에이전트가 아니거나 대화가 없으면 undefined */
  items(subId: string): ChatItem[] | undefined {
    return this.subItems.get(subId)
  }

  /** 셸 도구가 다른 AI CLI를 비대화로 실행함: 호출마다 호출한 쪽 아래의 서브로 만들고 지시를 보인다(모르면 명령) */
  onCliCall(agent: { id: string; name: string }, toolUseId: string, parentTool: string | undefined, calls: AgentCliCall[], command: string): void {
    if (this.clis.has(toolUseId) || calls.length === 0) return
    const owner = this.owner(agent.id)
    const list = this.subagents.get(owner) ?? []
    const parentId = parentTool ? this.subByTool.get(parentTool) : this.rootOf(agent.id)
    const caller = promptSender(parentId ? list.find((s) => s.id === parentId) : undefined, agent.name)
    this.subagents.set(owner, list)
    this.clis.set(toolUseId, [])
    for (const call of calls) this.addCli(toolUseId, { agentId: owner, parentId, call, caller, instruction: call.prompt ?? `지시를 알 수 없어 명령을 표시합니다.\n${command}` })
    this.notify.snapshot()
  }

  /** 호출(또는 그 호출의 실행) 하나의 서브를 만든다 */
  private addCli(toolUseId: string, run: Omit<CliRun, 'subId' | 'taskId'>, taskId?: string): CliRun {
    const runs = this.clis.get(toolUseId)!
    const list = this.subagents.get(run.agentId) ?? []
    let n = runs.length + 1
    let subId = runs.length === 0 ? `cli-${toolUseId}` : `cli-${toolUseId}-${n}`
    while (list.some((s) => s.id === subId)) subId = `cli-${toolUseId}-${++n}`
    const { call, parentId } = run
    list.push({ id: subId, type: call.agent ?? PROVIDER_LABEL[call.provider], description: run.instruction.slice(0, 80), status: 'running', provider: call.provider, ...(parentId ? { parentId } : {}), ...(call.model ? { model: call.model } : {}) })
    this.subagents.set(run.agentId, list)
    this.providers.set(subId, this.senderAi(run.agentId, parentId)) // 말풍선의 보낸 쪽 아이콘은 호출자
    this.addItem(subId, 'peer', run.instruction, undefined, undefined, run.caller)
    const made: CliRun = { ...run, subId, ...(taskId ? { taskId } : {}) }
    runs.push(made)
    return made
  }

  /** CLI를 부른 셸 도구의 출력. 백그라운드로 넘긴 것이면 작업 id만 기억한다 */
  cliOutput(toolUseId: string, text: string, background?: string): CliReport[] {
    const runs = this.clis.get(toolUseId)
    if (!runs) return []
    if (background) for (const c of runs) c.taskId = background
    else if (!runs[0]!.taskId) return this.showOutput(toolUseId, cliOutputText(text)) // taskId가 있으면 백그라운드로 넘겼다는 안내문이다
    return []
  }

  /**
   * 끝난 명령의 출력을 호출별 서브 대화에 도구·답변으로 넣고 최종 답변을 호출한 쪽에 보고한다.
   * 평문 호출이면 글 그대로 답변이다. 이벤트 출력을 요청했는데 뽑은 것이 없으면 원문을 서브 대화에만 보인다.
   * AI 세션이 시작되지 않은 호출의 서브는 지운다.
   */
  private showOutput(toolUseId: string, text: string): CliReport[] {
    const runs = this.clis.get(toolUseId)
    if (!runs) return []
    const source = runs.some((r) => r.call.events) ? (this.files.savedOutput(text) ?? text) : text
    const outcomes = cliOutcomes(runs.map((r) => r.call), source, (id) => this.files.agyLog(id))
    const reports: CliReport[] = []
    // 반복·재시도로 여러 번 돈 호출은 실행마다 서브를 나눈다. runs는 지우면 바뀌므로 사본으로 돈다
    ;[...runs].forEach((c, i) => {
      const o = outcomes[i]!
      if (o.failed) return this.removeCli(toolUseId, c)
      if (o.prompt !== undefined && c.call.prompt === undefined) this.setInstruction(c.subId, o.prompt)
      const results: [CliRun, CliOutcome][] = [[c, o]]
      for (const session of o.more ?? []) {
        const extra = this.addCli(toolUseId, { ...c, instruction: session.prompt ?? c.instruction }, c.taskId)
        results.push([extra, { entries: session.entries }])
      }
      for (const [run, result] of results) {
        const report = this.showOutcome(run, result)
        const toMain = report ? this.report({ ...run, provider: run.call.provider }, report) : undefined
        if (toMain) reports.push(toMain)
      }
    })
    if (outcomes.some((o) => o.more)) this.notify.snapshot()
    return reports
  }

  /** 명령에서 알 수 없던 지시를 기록에서 알게 됨 */
  private setInstruction(subId: string, text: string): void {
    const item = this.subItems.get(subId)?.[0]
    if (item?.kind !== 'peer') return
    item.text = text
    this.notify.push({ type: 'itemUpdate', agentId: subId, item: { ...item } })
  }

  /** 호출 하나의 결과를 서브 대화에 넣고 보고할 답변을 돌려준다 */
  private showOutcome(c: CliRun, o: CliOutcome): string | undefined {
    let report: string | undefined
    for (const e of o.entries ?? []) {
      if (e.kind === 'tool') this.addItem(c.subId, 'tool', e.summary, e.name, e.input)
      else this.addItem(c.subId, 'assistant', (report = e.text))
    }
    if (o.raw) {
      // 백그라운드 출력은 크게 읽으므로 평문은 끝부분만 보인다
      const raw = o.raw.slice(-20000)
      this.addItem(c.subId, 'assistant', raw)
      if (o.answer) report = raw
    }
    return report
  }

  /** 시작되지 않은 호출: 서브와 그 대화를 지운다(호출한 쪽의 도구 말풍선만 남는다) */
  private removeCli(toolUseId: string, c: CliRun): void {
    const list = this.list(c.agentId).filter((s) => s.id !== c.subId)
    if (list.length > 0) this.subagents.set(c.agentId, list)
    else this.subagents.delete(c.agentId)
    this.subItems.delete(c.subId)
    this.finals.delete(c.subId)
    this.providers.delete(c.subId)
    const rest = (this.clis.get(toolUseId) ?? []).filter((r) => r.subId !== c.subId)
    if (rest.length > 0) this.clis.set(toolUseId, rest)
    else this.clis.delete(toolUseId)
    this.notify.snapshot()
  }

  /** 도구가 거절 등으로 실행되지 않음 */
  cliNotRun(toolUseId: string): void {
    for (const c of this.clis.get(toolUseId) ?? []) this.removeCli(toolUseId, c)
  }

  /**
   * 전송 명령 없이 끝난 서브의 답을 보고한다: 보낸 서브에 그 AI의 전송 카드, 호출자 대화에 peer.
   * 호출자가 서브면 여기서 넣고, 메인이면 메인 대화에 넣을 내용을 돌려준다. echo: 같은 보고가 tool_result로 또 오면 한 번만 보인다.
   */
  private report(c: { agentId: string; subId: string; parentId?: string; provider: Provider; caller: string }, text: string, echo = false): CliReport | undefined {
    const card = sendCard(c.provider, c.caller, text)
    this.addItem(c.subId, 'tool', card.summary, card.name, card.input)
    const list = this.list(c.agentId)
    const from = promptSender(list.find((s) => s.id === c.subId), '서브에이전트')
    if (!list.some((s) => s.id === c.parentId)) return { text, from, fromProvider: c.provider }
    this.addItem(c.parentId!, 'peer', text, undefined, undefined, from, echo, undefined, c.provider)
    return undefined
  }

  /** CLI를 부른 셸 도구가 끝남. 백그라운드 실행은 도구가 곧바로 돌아오므로 작업이 끝날 때까지 둔다 */
  cliResult(toolUseId: string, status: 'completed' | 'failed' | 'stopped'): void {
    for (const c of this.clis.get(toolUseId) ?? []) {
      if (!c.taskId || status !== 'completed') this.setSubagent(c.agentId, c.subId, (s) => (s.status === status ? false : ((s.status = status), true)))
    }
  }

  /** 그 백그라운드 작업이 CLI 서브의 것인지(출력 파일은 이때만 읽는다) */
  isCliTask(taskId: string): boolean {
    return [...this.clis.values()].some((runs) => runs[0]!.taskId === taskId)
  }

  /** 백그라운드 셸 작업의 끝과 출력 */
  shellDone(taskId: string, status: 'completed' | 'failed' | 'stopped', output: string): CliReport[] {
    const reports: CliReport[] = []
    for (const [toolUseId, runs] of this.clis) {
      if (runs[0]!.taskId !== taskId) continue
      reports.push(...this.showOutput(toolUseId, cliOutputText(output)))
      for (const c of this.clis.get(toolUseId) ?? []) this.setSubagent(c.agentId, c.subId, (s) => (s.status === status ? false : ((s.status = status), true)))
    }
    return reports
  }

  /** 도구 호출 id로 띄운 서브에이전트 id(아직 시작되지 않았거나 모르면 undefined) */
  subIdOf(toolUseId: string): string | undefined {
    const r = this.retired.get(toolUseId)
    return this.subByTool.get(toolUseId) ?? (r ? this.revive(r, toolUseId) : undefined)
  }

  /**
   * 서브 안 메시지의 agent_id(=task_id, 재개해도 같다)로 그 메시지의 호출 id를 서브에 잇는다. 재개된 서브의 메시지는 앱이 모르는
   * 처음 Agent 호출 id(프로세스를 다시 연 뒤 등)로 오기 때문이다. 이 에이전트의 서브(목록·새 턴이 지운 것)가 아니면(숨김 작업 등) 만들지 않는다.
   */
  linkAgent(agentId: string, toolUseId: string, subId: string): void {
    if (this.subByTool.get(toolUseId) === subId) return
    if (this.list(agentId).some((s) => s.id === subId)) return this.link(subId, toolUseId)
    const r = [...this.retired.values()].find((x) => x.agentId === this.owner(agentId) && x.meta.id === subId)
    if (r) this.revive(r, toolUseId)
  }

  /** 지워진 서브의 메시지가 오면(재개 task_started 없이·tool_use_id 없이 재개) 그 서브를 작업 중으로 되살린다 */
  private revive(r: { agentId: string; meta: SubagentMeta }, toolUseId: string): string {
    const list = this.subagents.get(r.agentId) ?? []
    let sub = list.find((s) => s.id === r.meta.id)
    if (!sub) {
      sub = { ...r.meta, status: 'running' }
      list.push(sub)
      this.subagents.set(r.agentId, list)
      this.providers.set(sub.id, this.senderAi(r.agentId, sub.parentId))
    } else if (sub.status !== 'running') sub.status = 'running'
    this.link(sub.id, toolUseId)
    this.flushSends(r.agentId, sub.id)
    this.notify.snapshot()
    return sub.id
  }

  /** 도구 호출 id를 서브에 연결하고, 지워 둔 이전 호출 id도 같은 서브로 되돌린다 */
  private link(subId: string, toolUseId?: string): void {
    if (toolUseId) this.subByTool.set(toolUseId, subId)
    for (const [tool, r] of this.retired) {
      if (r.meta.id !== subId) continue
      this.retired.delete(tool)
      if (!this.subByTool.has(tool)) this.subByTool.set(tool, subId)
    }
  }

  onSubagent(agentId: string, ev: Extract<AgentEvent, { kind: 'subagent' }>, agentName: string): CliReport | undefined {
    let report: CliReport | undefined
    // 백그라운드 셸 작업(CLI 서브)의 종료 알림은 작업 id로 온다
    if (ev.phase === 'ended') {
      for (const c of [...this.clis.values()].flat()) if (c.taskId === ev.id) this.setSubagent(c.agentId, c.subId, (s) => (s.status === ev.status ? false : ((s.status = ev.status), true)))
    }
    const owner = this.owner(agentId)
    const list = this.subagents.get(owner) ?? []
    if (ev.phase === 'started') {
      const known = list.find((s) => s.id === ev.id)
      if (known) {
        // 먼저 만들어진 항목(설명이 비어 있던 것)은 뒤늦게 온 설명·종류로 채운다
        if (!known.description && ev.description) known.description = ev.description
        if (!known.type && ev.type) known.type = ev.type
        // 끝난 서브가 같은 task_id로 다시 시작됨(SendMessage로 재개): 작업 중으로 되돌리고 새 호출 id의 메시지도 귀속한다
        if (ev.toolUseId && !this.subByTool.has(ev.toolUseId)) {
          this.link(ev.id, ev.toolUseId)
          this.flushPrompt(ev.toolUseId)
        }
        this.flushSends(owner, ev.id)
        if (known.status === 'running') return undefined
        known.status = 'running'
        this.notify.snapshot()
        return
      }
      // 새 턴이 지운 서브가 재개된 것이면 모델·노력 수준을 이어받는다
      const old = [...this.retired.values()].find((r) => r.agentId === owner && r.meta.id === ev.id)?.meta
      const parentId = ev.parentId ?? old?.parentId ?? this.rootOf(agentId)
      // 도구로 부른 서브 아래의 내장 서브는 그 서브의 AI다(아이콘·모델 이름·보고 규칙)
      const inherited = list.find((s) => s.id === parentId)?.provider
      list.push({ id: ev.id, description: ev.description || old?.description || '', type: ev.type ?? old?.type, status: 'running', parentId, ...(inherited ? { provider: inherited } : {}), ...(old?.model ? { model: old.model } : {}), ...(old?.effort ? { effort: old.effort } : {}) })
      this.subagents.set(owner, list)
      this.providers.set(ev.id, this.senderAi(owner, parentId))
      this.link(ev.id, ev.toolUseId)
      if (ev.toolUseId) this.flushPrompt(ev.toolUseId)
      this.flushSends(owner, ev.id)
    } else {
      const sub = list.find((s) => s.id === ev.id)
      // 보고는 task_updated(completed)가 먼저 와 상태가 같아져도 처리해야 한다
      if (sub && ev.report) this.deliverReport(sub, ev.report, list)
      else if (sub && ev.status === 'completed') report = this.handback(owner, sub, list, agentName)
      if (!sub || sub.status === ev.status) return report
      sub.status = ev.status
    }
    this.notify.snapshot()
    return report
  }

  /**
   * Claude 내장 서브가 SubagentHandback 없이(자동 모드가 아니면 그 도구가 없다) 답변으로 끝나면 그 답을 호출자에게 보고한다.
   * 완료 알림이 두 번 와도 한 번만 넣는다. 재개된 서브는 마지막으로 받은 메시지 뒤만 본다. Codex·agy의 자동 보고는 각 기록 해석기가 만든다.
   */
  private handback(agentId: string, sub: SubagentMeta, list: SubagentMeta[], agentName: string): CliReport | undefined {
    if ((sub.provider ?? this.providerOf(agentId)) !== 'claude' || this.reported.has(sub.id)) return undefined
    const items = this.subItems.get(sub.id) ?? []
    const answer = this.finals.get(sub.id)
    if (answer === undefined || items.slice(items.findLastIndex((i) => i.kind === 'peer') + 1).some((i) => i.tool === 'SubagentHandback')) return undefined
    this.reported.add(sub.id)
    const caller = promptSender(list.find((s) => s.id === sub.parentId), agentName)
    return this.report({ agentId, subId: sub.id, parentId: sub.parentId, provider: 'claude', caller }, answer.trim(), true)
  }

  /** 중첩 서브에이전트의 보고를 부모 서브에이전트 대화에 peer 말풍선으로 넣는다(최상위 서브의 보고는 origin.peer로 따로 온다) */
  private deliverReport(sub: SubagentMeta, report: string, list: SubagentMeta[]): void {
    if (!sub.parentId || this.reported.has(sub.id)) return
    const parent = list.find((s) => s.id === sub.parentId)
    let parentTool: string | undefined
    for (const [tool, id] of this.subByTool) if (id === sub.parentId) parentTool = tool
    if (!parent || !parentTool) return
    this.reported.add(sub.id)
    const last = (this.subItems.get(parent.id) ?? []).at(-1)
    if (last?.kind === 'peer' && last.text === report) return
    this.subItem(parentTool, 'peer', report, undefined, undefined, promptSender(sub, '서브에이전트'))
  }

  /** onlyEnded: 끝난 서브만 지우고 아직 도는 서브(백그라운드)는 목록·대화·연결을 남긴다(새 턴) */
  clearSubagents(agentId: string, onlyEnded = false): void {
    const list = this.subagents.get(agentId) ?? []
    const ids = new Set(list.filter((s) => !onlyEnded || (s.status !== 'running' && !this.underLive(list, s))).map((s) => s.id))
    if (!onlyEnded) for (const [run, owner] of this.runOwners) if (owner === agentId) {
      this.runOwners.delete(run)
      this.live.delete(run)
    }
    for (const id of ids) {
      this.subItems.delete(id)
      this.finals.delete(id)
      this.reported.delete(id)
      this.providers.delete(id)
      this.echoes.delete(id)
    }
    for (const [tool, runs] of this.clis) if (runs.some((c) => ids.has(c.subId))) {
      const rest = runs.filter((c) => !ids.has(c.subId))
      if (rest.length > 0) this.clis.set(tool, rest)
      else this.clis.delete(tool)
    }
    for (const [tool, id] of this.subByTool) {
      if (!ids.has(id)) continue
      const meta = list.find((s) => s.id === id)
      if (meta && onlyEnded) this.retired.set(tool, { agentId, meta: { ...meta } })
      this.subByTool.delete(tool)
    }
    // 전체 지우기(새 실행·삭제)는 되살릴 서브·보관한 지시도 남기지 않는다. 새 턴 지우기는 오래된 것부터 200개만 둔다
    if (!onlyEnded) {
      for (const [tool, r] of this.retired) if (r.agentId === agentId) this.retired.delete(tool)
      this.sends = this.sends.filter((p) => p.agentId !== agentId)
    }
    for (const tool of [...this.retired.keys()].slice(0, Math.max(0, this.retired.size - 200))) this.retired.delete(tool)
    const kept = list.filter((s) => !ids.has(s.id))
    if (kept.length > 0) this.subagents.set(agentId, kept)
    else this.subagents.delete(agentId)
  }

  /** 서브에이전트 표시 이름(목록과 같은 규칙: type 우선, 없으면 설명). 못 찾으면(다시 켠 뒤 아직 안 움직인 서브 등) fallback */
  subagentLabel(agentId: string, toolUseId: string, fallback = ''): string {
    const id = this.subByTool.get(toolUseId)
    const meta = id ? this.list(agentId).find((s) => s.id === id) : this.retired.get(toolUseId)?.meta
    return meta ? promptSender(meta, '서브에이전트') : fallback || '서브에이전트'
  }

  /** 서브에이전트 대화 한 줄을 만들어 알린다(귀속 못 하는 메시지는 버린다) */
  subItem(toolUseId: string, kind: ChatItem['kind'], text: string, tool?: string, input?: unknown, from?: string, echo = false): void {
    const id = this.subIdOf(toolUseId)
    if (id) this.addItem(id, kind, text, tool, input, from, echo)
  }

  /** 기록에서 뒤늦게 만드는 도구 카드: 목록에 있는 서브에만 넣는다(새 턴이 지운 서브를 되살리지 않는다) */
  subCard(toolUseId: string, callId: string, text: string, tool: string, input: unknown): void {
    const id = this.subByTool.get(toolUseId)
    if (id) this.addItem(id, 'tool', text, tool, input, undefined, false, callId)
  }

  /** subCard로 넣은 카드의 내용을 바꾼다 */
  updateSubCard(toolUseId: string, callId: string, text: string, tool: string, input: unknown): void {
    this.updateCard(this.subByTool.get(toolUseId), callId, text, tool, input)
  }

  private updateCard(id: string | undefined, callId: string, text: string, tool: string, input: unknown): void {
    const item = id ? this.subItems.get(id)?.find((i) => i.callId === callId) : undefined
    if (!id || !item) return
    Object.assign(item, { text, tool, input })
    this.notify.push({ type: 'itemUpdate', agentId: id, item: { ...item } })
    this.absorbAnswer(id, item) // 본문이 뒤늦게 채워진 전송 카드
  }

  /** 서브에이전트 대화에 사용자 말풍선 한 줄(질문에 고른 답) */
  userItem(subId: string, text: string): void {
    this.addItem(subId, 'user', text)
  }

  /** 서브에이전트 대화에 에이전트 말풍선 한 줄(질문 내용) */
  agentItem(subId: string, text: string): void {
    this.addItem(subId, 'assistant', text)
  }

  /** 서브에이전트 id의 대화에 한 줄을 넣어 알린다. echo: 받는 쪽 사본이 돌아오면 한 번만 보이도록 본문을 기억한다 */
  private addItem(id: string, kind: ChatItem['kind'], text: string, tool?: string, input?: unknown, from?: string, echo = false, callId?: string, sender?: Provider): void {
    const list = this.subItems.get(id) ?? []
    if (kind === 'assistant') this.finals.set(id, text)
    else this.finals.delete(id)
    if (kind === 'assistant' && this.alreadySent(id, list, text)) return
    const fromProvider = kind === 'peer' && from !== undefined ? (sender ?? this.providers.get(id)) : undefined
    const item: ChatItem = { id: randomUUID(), ts: Date.now(), kind, text, tool, input, from, ...(fromProvider ? { fromProvider } : {}), ...(callId ? { callId } : {}) }
    if (kind === 'peer') this.reported.delete(id) // 새 지시·메시지를 받았으니 다음 완료는 새 보고다
    if (echo) this.echoes.set(id, [...(this.echoes.get(id) ?? []), text.trim()].slice(-20))
    list.push(item)
    if (list.length > MAX_SUB_ITEMS) list.splice(0, list.length - MAX_SUB_ITEMS)
    this.subItems.set(id, list)
    this.notify.push({ type: 'item', agentId: id, item })
    if (kind === 'tool') this.absorbAnswer(id, item)
  }

  /**
   * 호출자에게 보낸 답변은 전송 카드로만 보인다(펼치면 전문). 카드와 답변은 어느 쪽이 먼저 와도 같은 턴 안에서만 짝짓고, 남는 것은 카드다.
   * 턴은 호출자(첫 지시를 보낸 쪽)의 메시지로 나뉜다. 하위 서브의 보고 같은 다른 메시지는 턴을 나누지 않는다.
   */
  private turnStarts(list: ChatItem[]): number[] {
    const caller = list.find((i) => i.kind === 'peer')?.from
    return [0, ...list.flatMap((i, at) => (at > 0 && i.kind === 'peer' && i.from === caller ? [at] : []))]
  }

  /** 답변이 왔는데 이번 턴의 전송 카드가 이미 같은 글이면 true. 카드를 다시 알려 화면의 스트리밍 임시 말풍선을 지운다(같은 id라 줄은 늘지 않는다) */
  private alreadySent(id: string, list: ChatItem[], text: string): boolean {
    const card = list.slice(this.turnStarts(list).at(-1)).find((i) => i.kind === 'tool' && !this.absorbed.has(i) && sentBody(i.tool, i.input)?.trim() === text.trim())
    if (!card) return false
    this.absorbed.add(card)
    this.notify.push({ type: 'item', agentId: id, item: card })
    return true
  }

  /** 전송 카드가 들어왔거나 본문이 채워짐: 같은 턴의 같은 답변 줄을 지운다 */
  private absorbAnswer(id: string, card: ChatItem): void {
    const body = sentBody(card.tool, card.input)?.trim()
    const list = this.subItems.get(id)
    if (!body || !list || this.absorbed.has(card)) return
    const starts = this.turnStarts(list)
    const turn = starts.findLastIndex((at) => at <= list.indexOf(card))
    const answers = (n: number): ChatItem[] => list.slice(starts[n], starts[n + 1]).filter((i) => i.kind === 'assistant')
    // 기록에서 읽는 자동 보고 카드는 다음 지시 뒤에 올 수 있다: 이번 턴에 답이 아직 없으면 지난 턴의 마지막 답이다
    const own = answers(turn)
    const candidates = own.length === 0 && turn > 0 && card.callId?.includes('#send') ? answers(turn - 1).slice(-1) : own
    const answer = candidates.findLast((i) => i.text.trim() === body)
    if (!answer) return
    list.splice(list.indexOf(answer), 1)
    this.absorbed.add(card)
    this.notify.push({ type: 'itemRemove', agentId: id, id: answer.id })
  }

  /** Agent 도구 호출의 지시(prompt)를 그 서브에이전트 자신의 대화에 peer 말풍선으로 넣는다. 서브에이전트 시작 알림이 더 늦으면 그때 넣는다. */
  onAgentCall(agent: { id: string; name: string }, toolUseId: string, parentTool: string | undefined, input: unknown): void {
    const prompt = typeof input === 'object' && input !== null ? (input as Record<string, unknown>).prompt : undefined
    if (typeof prompt !== 'string' || prompt.trim() === '') return
    const parentId = parentTool ? this.subByTool.get(parentTool) : this.rootOf(agent.id)
    const parent = parentId ? this.list(agent.id).find((s) => s.id === parentId) : undefined
    this.agentPrompts.set(toolUseId, { text: prompt, from: promptSender(parent, agent.name) })
    this.flushPrompt(toolUseId)
  }

  /**
   * SendMessage 도구 호출({to, message})을 받는 서브에이전트 대화에 peer 말풍선으로 넣는다.
   * 받는 서브가 도는 중이면 바로 넣는다. 끝났거나(새 턴이 지운 것 포함) 아직 모르면(프로세스를 다시 연 뒤 재개) 받는 서브 id로 보관했다가
   * 그 서브가 시작·재개될 때 넣는다. 끝내 서브로 나타나지 않는 수신자의 지시, 오류로 끝난 호출의 지시는 보이지 않는다.
   */
  onSendMessage(agent: { id: string; name: string }, toolUseId: string, parentTool: string | undefined, input: unknown): void {
    const o = typeof input === 'object' && input !== null ? (input as Record<string, unknown>) : {}
    if (typeof o.to !== 'string' || typeof o.message !== 'string' || o.message.trim() === '') return
    const list = this.list(agent.id)
    const parentId = parentTool ? this.subByTool.get(parentTool) : this.rootOf(agent.id)
    const parent = parentId ? list.find((s) => s.id === parentId) : undefined
    const from = promptSender(parent, agent.name)
    const target = list.find((s) => s.id === o.to)
    if (target?.status === 'running') return this.addItem(target.id, 'peer', o.message, undefined, undefined, from, true)
    this.sends.push({ agentId: this.owner(agent.id), tool: toolUseId, to: o.to, text: o.message, from })
    if (this.sends.length > MAX_SENDS) this.sends.splice(0, this.sends.length - MAX_SENDS)
  }

  /** 도구 호출이 오류로 끝남(권한 거부·중단 등): 그 SendMessage 지시는 전달되지 않았으니 보관하지 않는다 */
  onToolFailed(toolUseId: string): void {
    this.sends = this.sends.filter((p) => p.tool !== toolUseId)
  }

  /** 이 서브에 보관해 둔 SendMessage 지시를 대화에 넣는다 */
  private flushSends(agentId: string, subId: string): void {
    const mine = this.sends.filter((p) => p.agentId === agentId && p.to === subId)
    if (mine.length === 0) return
    this.sends = this.sends.filter((p) => !mine.includes(p))
    for (const p of mine) this.addItem(subId, 'peer', p.text, undefined, undefined, p.from, true)
  }

  private flushPrompt(toolUseId: string): void {
    const p = this.agentPrompts.get(toolUseId)
    if (!p || !this.subByTool.has(toolUseId)) return
    this.agentPrompts.delete(toolUseId)
    this.subItem(toolUseId, 'peer', p.text, undefined, undefined, p.from, true)
  }

  /** 서브에이전트 하나를 고쳐 쓰고, 바뀌었으면(변경 함수가 true) 스냅샷을 보낸다 */
  setSubagent(agentId: string, subId: string | undefined, change: (s: SubagentMeta) => boolean): void {
    const sub = subId ? this.list(agentId).find((s) => s.id === subId) : undefined
    if (sub && change(sub)) this.notify.snapshot()
  }

  /**
   * 뒤늦게 알게 된 서브의 이름·상위를 비어 있는 곳에만 채운다(상태는 바꾸지 않아 끝난 서브가 되살아나지 않는다).
   * 새 턴이 지운 서브면 보관한 사본에 채워, 나중에 재개될 때 이름이 보이게 한다
   */
  nameSubagent(agentId: string, subId: string, name: { description: string; type?: string; parentId?: string }): void {
    const root = this.rootOf(agentId) // 실행 서브 바로 아래로 두었던 것은 뒤늦게 안 상위가 있으면 그리로 옮긴다
    const fill = (s: SubagentMeta): boolean => {
      const next = { description: s.description || name.description, type: s.type || name.type, parentId: s.parentId && s.parentId !== root ? s.parentId : (name.parentId ?? s.parentId) }
      if (next.description === s.description && next.type === s.type && next.parentId === s.parentId) return false
      Object.assign(s, next)
      return true
    }
    this.setSubagent(agentId, subId, fill)
    for (const r of this.retired.values()) if (r.agentId === this.owner(agentId) && r.meta.id === subId) fill(r.meta)
  }

  setSubEffort(agentId: string, subId: string, level: string): void {
    this.setSubagent(agentId, subId, (s) => (s.effort === level ? false : ((s.effort = level), true)))
  }

  /** 작업 중단: CLI로 부른 것도 중지 */
  stopCli(agentId: string): void {
    for (const s of this.list(agentId)) if (s.provider && s.status === 'running' && !this.underLive(this.list(agentId), s)) this.setSubagent(agentId, s.id, (x) => ((x.status = 'stopped'), true))
  }

  /** 실행이 끝났는데 아직 running인 서브에이전트는 중지로 표시. keepCli: CLI로 부른 것은 셸 결과가 올 때까지 둔다(턴이 끝나도 명령은 돈다) */
  stopSubagents(agentId: string, keepCli = false): void {
    const list = this.subagents.get(agentId) ?? []
    const running = list.filter((s) => s.status === 'running' && !(keepCli && s.provider) && !this.underLive(list, s))
    if (running.length === 0) return
    for (const s of running) s.status = 'stopped'
    this.notify.snapshot()
  }
}
