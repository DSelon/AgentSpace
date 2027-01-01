import type { AgentCliCall } from '../core/agentCli'
import type { AgentEvent } from '../core/agentEvent'
import { isObj } from '../core/guards'
import { promptSender } from '../core/promptSender'
import type { ChatItem, Provider, SubagentMeta } from '../shared/types'
import type { CliFiles } from './cliFiles'
import { SubChats, type SubItemExtra } from './subagents/chat'
import { CliSubs } from './subagents/cli'
import { reportToCaller, type CliReport } from './subagents/report'
import { SubRoster, type SubEndStatus, type SubNotify } from './subagents/roster'

/** 받을 서브가 아직 시작되지 않은 SendMessage 지시를 보관하는 최대 수(오래된 것부터 버린다) */
const MAX_SENDS = 50

/**
 * 에이전트별 서브에이전트 목록과 서브에이전트 대화의 공개 창구(런타임 전용, 저장하지 않는다).
 * 상시 프로세스 출력의 서브에이전트 이벤트·parent_tool_use_id 메시지를 서브에이전트에 귀속하고, 바뀌면 notify로 알린다.
 * 목록·상태는 subagents/roster, 대화는 subagents/chat, 셸의 CLI로 부른 서브는 subagents/cli가 맡는다.
 */
export class SubagentTracker {
  private roster: SubRoster
  private chats: SubChats
  private clis: CliSubs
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

  constructor(
    private notify: SubNotify,
    providerOf: (agentId: string) => Provider = () => 'claude',
    files: CliFiles = { agyLog: () => undefined, savedOutput: () => undefined }
  ) {
    this.roster = new SubRoster(notify, providerOf)
    this.chats = new SubChats(notify)
    this.clis = new CliSubs(notify, files, this.roster, this.chats)
  }

  /** 서브 대화에 넣을 peer가 방금 도구 호출로 만든 말풍선의 되돌아온 사본이면 true(한 번만 소비한다) */
  isEcho(toolUseId: string, text: string): boolean {
    return this.chats.takeEcho(this.subByTool.get(toolUseId), text)
  }

  /** 그 서브 대화의 마지막 줄이 같은 본문의 peer이면 true(같은 보고가 task_notification과 tool_result로 두 번 오는 경우) */
  endsWithPeer(toolUseId: string, text: string): boolean {
    return this.chats.endsWithPeer(this.subByTool.get(toolUseId), text)
  }

  /** 에이전트의 서브에이전트 목록(없으면 빈 목록). 실행 id면 부른 메인 에이전트의 목록 */
  list(agentId: string): SubagentMeta[] {
    return this.roster.list(agentId)
  }

  // ---------- 도구로 부른 서브(main/delegate) ----------

  /** 실행 서브를 만들고(이어 쓰면 같은 서브를 작업 중으로) 호출자의 지시를 보인다 */
  startRun(agentId: string, meta: SubagentMeta, prompt: string, caller: string): void {
    const owner = this.roster.owner(agentId)
    const known = this.list(owner).find((s) => s.id === meta.id)
    if (known) Object.assign(known, meta)
    else this.roster.add(owner, { ...meta })
    this.roster.openRun(owner, meta.id)
    this.chats.setSender(meta.id, this.roster.senderAi(owner, meta.parentId))
    this.chats.add(meta.id, 'peer', prompt, { from: caller })
    this.notify.snapshot()
  }

  /** 실행 서브 자신의 대화에 한 줄. fromProvider: 받은 메시지의 보낸 AI */
  runItem(runId: string, kind: ChatItem['kind'], text: string, { fromProvider, ...extra }: { tool?: string; input?: unknown; from?: string; fromProvider?: Provider; callId?: string } = {}): void {
    this.chats.add(runId, kind, text, { ...extra, sender: fromProvider })
  }

  runCard(runId: string, callId: string, text: string, tool: string, input: unknown): void {
    this.chats.updateCard(runId, callId, text, tool, input)
  }

  /** 실행이 끝남: 서브 상태를 바꾸고 그 아래에 남은 작업 중 서브는 중지 */
  endRun(runId: string, status: SubEndStatus): void {
    this.roster.endRun(runId, status)
  }

  /** 실행의 답을 호출자에게 보고한다(서브 창의 전송 카드 + 호출자 대화의 peer). 호출자가 메인이면 메인 대화에 넣을 내용을 돌려준다 */
  reportRun(runId: string, provider: Provider, caller: string, text: string): CliReport | undefined {
    const owner = this.roster.owner(runId)
    const parentId = this.list(owner).find((s) => s.id === runId)?.parentId
    return reportToCaller(this.roster, this.chats, { agentId: owner, subId: runId, parentId, provider, caller }, text)
  }

  /** 아직 도는 실행과 그 아래 서브의 id들(호출자의 파일 작업 표시를 남길 대상) */
  liveRuns(): ReadonlySet<string> {
    return this.roster.liveRuns()
  }

  /** 서브에이전트 대화. 서브에이전트가 아니거나 대화가 없으면 undefined */
  items(subId: string): ChatItem[] | undefined {
    return this.chats.items(subId)
  }

  // ---------- 셸의 CLI로 부른 서브(subagents/cli) ----------

  /** 셸 도구가 다른 AI CLI를 비대화로 실행함 */
  onCliCall(agent: { id: string; name: string }, toolUseId: string, parentTool: string | undefined, calls: AgentCliCall[], command: string): void {
    const owner = this.roster.owner(agent.id)
    const parentId = parentTool ? this.subByTool.get(parentTool) : this.roster.rootOf(agent.id)
    const caller = promptSender(parentId ? this.list(owner).find((s) => s.id === parentId) : undefined, agent.name)
    this.clis.onCall(toolUseId, { agentId: owner, parentId, caller }, calls, command)
  }

  /** CLI를 부른 셸 도구의 출력 */
  cliOutput(toolUseId: string, text: string, background?: string): CliReport[] {
    return this.clis.output(toolUseId, text, background)
  }

  /** 도구가 거절 등으로 실행되지 않음 */
  cliNotRun(toolUseId: string): void {
    this.clis.notRun(toolUseId)
  }

  /** CLI를 부른 셸 도구가 끝남 */
  cliResult(toolUseId: string, status: SubEndStatus): void {
    this.clis.result(toolUseId, status)
  }

  /** 그 백그라운드 작업이 CLI 서브의 것인지 */
  isCliTask(taskId: string): boolean {
    return this.clis.isTask(taskId)
  }

  /** 백그라운드 셸 작업의 끝과 출력 */
  shellDone(taskId: string, status: SubEndStatus, output: string): CliReport[] {
    return this.clis.shellDone(taskId, status, output)
  }

  // ---------- 도구 호출 id와 서브의 연결 ----------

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
    const r = [...this.retired.values()].find((x) => x.agentId === this.roster.owner(agentId) && x.meta.id === subId)
    if (r) this.revive(r, toolUseId)
  }

  /** 지워진 서브의 메시지가 오면(재개 task_started 없이·tool_use_id 없이 재개) 그 서브를 작업 중으로 되살린다 */
  private revive(r: { agentId: string; meta: SubagentMeta }, toolUseId: string): string {
    let sub = this.list(r.agentId).find((s) => s.id === r.meta.id)
    if (!sub) {
      sub = { ...r.meta, status: 'running' }
      this.roster.add(r.agentId, sub)
      this.chats.setSender(sub.id, this.roster.senderAi(r.agentId, sub.parentId))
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

  // ---------- 시작·종료·보고 ----------

  onSubagent(agentId: string, ev: Extract<AgentEvent, { kind: 'subagent' }>, agentName: string): CliReport | undefined {
    let report: CliReport | undefined
    // 백그라운드 셸 작업(CLI 서브)의 종료 알림은 작업 id로 온다
    if (ev.phase === 'ended') this.clis.taskEnded(ev.id, ev.status)
    const owner = this.roster.owner(agentId)
    const list = this.list(owner)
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
      const parentId = ev.parentId ?? old?.parentId ?? this.roster.rootOf(agentId)
      // 도구로 부른 서브 아래의 내장 서브는 그 서브의 AI다(아이콘·모델 이름·보고 규칙)
      const inherited = list.find((s) => s.id === parentId)?.provider
      this.roster.add(owner, { id: ev.id, description: ev.description || old?.description || '', type: ev.type ?? old?.type, status: 'running', parentId, ...(inherited ? { provider: inherited } : {}), ...(old?.model ? { model: old.model } : {}), ...(old?.effort ? { effort: old.effort } : {}) })
      this.chats.setSender(ev.id, this.roster.senderAi(owner, parentId))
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
    if ((sub.provider ?? this.roster.aiOf(agentId)) !== 'claude' || this.chats.reported.has(sub.id)) return undefined
    const items = this.chats.items(sub.id) ?? []
    const answer = this.chats.finalAnswer(sub.id)
    if (answer === undefined || items.slice(items.findLastIndex((i) => i.kind === 'peer') + 1).some((i) => i.tool === 'SubagentHandback')) return undefined
    this.chats.reported.add(sub.id)
    const caller = promptSender(list.find((s) => s.id === sub.parentId), agentName)
    return reportToCaller(this.roster, this.chats, { agentId, subId: sub.id, parentId: sub.parentId, provider: 'claude', caller }, answer.trim(), true)
  }

  /** 중첩 서브에이전트의 보고를 부모 서브에이전트 대화에 peer 말풍선으로 넣는다(최상위 서브의 보고는 origin.peer로 따로 온다) */
  private deliverReport(sub: SubagentMeta, report: string, list: SubagentMeta[]): void {
    if (!sub.parentId || this.chats.reported.has(sub.id)) return
    const parent = list.find((s) => s.id === sub.parentId)
    let parentTool: string | undefined
    for (const [tool, id] of this.subByTool) if (id === sub.parentId) parentTool = tool
    if (!parent || !parentTool) return
    this.chats.reported.add(sub.id)
    const last = (this.chats.items(parent.id) ?? []).at(-1)
    if (last?.kind === 'peer' && last.text === report) return
    this.subItem(parentTool, 'peer', report, { from: promptSender(sub, '서브에이전트') })
  }

  /** onlyEnded: 끝난 서브만 지우고 아직 도는 서브(백그라운드)는 목록·대화·연결을 남긴다(새 턴) */
  clearSubagents(agentId: string, onlyEnded = false): void {
    // 실행을 잊기 전에 고른다(agentId는 메인 에이전트라 list는 그 에이전트의 목록이다)
    const list = this.list(agentId)
    const ids = new Set(list.filter((s) => !onlyEnded || (s.status !== 'running' && !this.roster.underLive(list, s))).map((s) => s.id))
    if (!onlyEnded) this.roster.forgetRuns(agentId)
    for (const id of ids) this.chats.forget(id)
    this.clis.forget(ids)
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
    this.roster.replace(agentId, list.filter((s) => !ids.has(s.id)))
  }

  /** 서브에이전트 표시 이름(목록과 같은 규칙: type 우선, 없으면 설명). 못 찾으면(다시 켠 뒤 아직 안 움직인 서브 등) fallback */
  subagentLabel(agentId: string, toolUseId: string, fallback = ''): string {
    const id = this.subByTool.get(toolUseId)
    const meta = id ? this.list(agentId).find((s) => s.id === id) : this.retired.get(toolUseId)?.meta
    return meta ? promptSender(meta, '서브에이전트') : fallback || '서브에이전트'
  }

  /** 서브에이전트 대화 한 줄을 만들어 알린다(귀속 못 하는 메시지는 버린다). echo: 받는 쪽 사본이 돌아오면 한 번만 보인다 */
  subItem(toolUseId: string, kind: ChatItem['kind'], text: string, extra: Pick<SubItemExtra, 'tool' | 'input' | 'from' | 'echo'> = {}): void {
    const id = this.subIdOf(toolUseId)
    if (id) this.chats.add(id, kind, text, extra)
  }

  /** 기록에서 뒤늦게 만드는 도구 카드: 목록에 있는 서브에만 넣는다(새 턴이 지운 서브를 되살리지 않는다) */
  subCard(toolUseId: string, callId: string, text: string, tool: string, input: unknown): void {
    const id = this.subByTool.get(toolUseId)
    if (id) this.chats.add(id, 'tool', text, { tool, input, callId })
  }

  /** subCard로 넣은 카드의 내용을 바꾼다 */
  updateSubCard(toolUseId: string, callId: string, text: string, tool: string, input: unknown): void {
    this.chats.updateCard(this.subByTool.get(toolUseId), callId, text, tool, input)
  }

  /** 서브에이전트 대화에 사용자 말풍선 한 줄(질문에 고른 답) */
  userItem(subId: string, text: string): void {
    this.chats.add(subId, 'user', text)
  }

  /** 서브에이전트 대화에 에이전트 말풍선 한 줄(질문 내용) */
  agentItem(subId: string, text: string): void {
    this.chats.add(subId, 'assistant', text)
  }

  // ---------- 지시 전달(Agent·SendMessage 호출) ----------

  /** Agent 도구 호출의 지시(prompt)를 그 서브에이전트 자신의 대화에 peer 말풍선으로 넣는다. 서브에이전트 시작 알림이 더 늦으면 그때 넣는다. */
  onAgentCall(agent: { id: string; name: string }, toolUseId: string, parentTool: string | undefined, input: unknown): void {
    const prompt = isObj(input) ? input.prompt : undefined
    if (typeof prompt !== 'string' || prompt.trim() === '') return
    const parentId = parentTool ? this.subByTool.get(parentTool) : this.roster.rootOf(agent.id)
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
    const o = isObj(input) ? input : {}
    if (typeof o.to !== 'string' || typeof o.message !== 'string' || o.message.trim() === '') return
    const list = this.list(agent.id)
    const parentId = parentTool ? this.subByTool.get(parentTool) : this.roster.rootOf(agent.id)
    const parent = parentId ? list.find((s) => s.id === parentId) : undefined
    const from = promptSender(parent, agent.name)
    const target = list.find((s) => s.id === o.to)
    if (target?.status === 'running') return this.chats.add(target.id, 'peer', o.message, { from, echo: true })
    this.sends.push({ agentId: this.roster.owner(agent.id), tool: toolUseId, to: o.to, text: o.message, from })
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
    for (const p of mine) this.chats.add(subId, 'peer', p.text, { from: p.from, echo: true })
  }

  private flushPrompt(toolUseId: string): void {
    const p = this.agentPrompts.get(toolUseId)
    if (!p || !this.subByTool.has(toolUseId)) return
    this.agentPrompts.delete(toolUseId)
    this.subItem(toolUseId, 'peer', p.text, { from: p.from, echo: true })
  }

  // ---------- 상태·이름 ----------

  /** 서브에이전트 하나를 고쳐 쓰고, 바뀌었으면(변경 함수가 true) 스냅샷을 보낸다 */
  setSubagent(agentId: string, subId: string | undefined, change: (s: SubagentMeta) => boolean): void {
    this.roster.change(agentId, subId, change)
  }

  /**
   * 뒤늦게 알게 된 서브의 이름·상위를 비어 있는 곳에만 채운다(상태는 바꾸지 않아 끝난 서브가 되살아나지 않는다).
   * 새 턴이 지운 서브면 보관한 사본에 채워, 나중에 재개될 때 이름이 보이게 한다
   */
  nameSubagent(agentId: string, subId: string, name: { description: string; type?: string; parentId?: string }): void {
    const root = this.roster.rootOf(agentId) // 실행 서브 바로 아래로 두었던 것은 뒤늦게 안 상위가 있으면 그리로 옮긴다
    const fill = (s: SubagentMeta): boolean => {
      const next = { description: s.description || name.description, type: s.type || name.type, parentId: s.parentId && s.parentId !== root ? s.parentId : (name.parentId ?? s.parentId) }
      if (next.description === s.description && next.type === s.type && next.parentId === s.parentId) return false
      Object.assign(s, next)
      return true
    }
    this.setSubagent(agentId, subId, fill)
    for (const r of this.retired.values()) if (r.agentId === this.roster.owner(agentId) && r.meta.id === subId) fill(r.meta)
  }

  setSubEffort(agentId: string, subId: string, level: string): void {
    this.setSubagent(agentId, subId, (s) => (s.effort === level ? false : ((s.effort = level), true)))
  }

  /** 작업 중단: CLI로 부른 것도 중지 */
  stopCli(agentId: string): void {
    this.roster.stopCli(agentId)
  }

  /** 실행이 끝났는데 아직 running인 서브에이전트는 중지로 표시. keepCli: CLI로 부른 것은 셸 결과가 올 때까지 둔다 */
  stopSubagents(agentId: string, keepCli = false): void {
    this.roster.stopRunning(agentId, keepCli)
  }
}
