import { randomUUID } from 'node:crypto'
import type { AgentEvent } from '../core/sdkMessages'
import { promptSender } from '../core/promptSender'
import type { ChatItem, Provider, PushEvent, SubagentMeta } from '../shared/types'

const MAX_SUB_ITEMS = 500

/**
 * 에이전트별 서브에이전트 목록과 서브에이전트 대화(런타임 전용, 저장하지 않는다).
 * 상시 프로세스 출력의 서브에이전트 이벤트·parent_tool_use_id 메시지를 서브에이전트에 귀속하고, 바뀌면 notify로 알린다.
 */
export class SubagentTracker {
  /** 에이전트별 서브에이전트(런타임 전용. setStatus가 runtime을 덮어쓰므로 따로 둔다) */
  private subagents = new Map<string, SubagentMeta[]>()
  /** 서브에이전트 대화(런타임 전용, 서브에이전트 id별). 저장하지 않으며 새 실행/삭제 때 부모 목록과 함께 지운다 */
  private subItems = new Map<string, ChatItem[]>()
  /** 서브에이전트를 띄운 도구 호출 id(task_started.tool_use_id) -> 서브에이전트 id. 메시지의 parent_tool_use_id로 귀속한다 */
  private subByTool = new Map<string, string>()
  /** 서브에이전트가 아직 시작되지 않은 Agent 호출의 지시(도구 호출 id → 지시) */
  private agentPrompts = new Map<string, { text: string; from: string }>()

  /** 서브에이전트 id -> 그 서브를 띄운 에이전트의 제공자(말풍선 보낸 쪽 아이콘). 서브와 상위는 같은 제공자다 */
  private providers = new Map<string, Provider>()
  /** 서브에이전트 id -> 도구 호출(SendMessage·Agent)로 이미 말풍선을 만든 메시지 본문. 같은 메시지가 수신 쪽 origin.peer로 또 돌아오면 한 번만 보인다 */
  private echoes = new Map<string, string[]>()

  constructor(private notify: { snapshot(): void; push(e: PushEvent): void }, private providerOf: (agentId: string) => Provider = () => 'claude') {}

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

  /** 에이전트의 서브에이전트 목록(없으면 빈 목록) */
  list(agentId: string): SubagentMeta[] {
    return this.subagents.get(agentId) ?? []
  }

  /** 서브에이전트 대화. 서브에이전트가 아니거나 대화가 없으면 undefined */
  items(subId: string): ChatItem[] | undefined {
    return this.subItems.get(subId)
  }

  /** 도구 호출 id로 띄운 서브에이전트 id(아직 시작되지 않았거나 모르면 undefined) */
  subIdOf(toolUseId: string): string | undefined {
    return this.subByTool.get(toolUseId)
  }

  onSubagent(agentId: string, ev: Extract<AgentEvent, { kind: 'subagent' }>): void {
    const list = this.subagents.get(agentId) ?? []
    if (ev.phase === 'started') {
      const known = list.find((s) => s.id === ev.id)
      if (known) {
        // 먼저 만들어진 항목(설명이 비어 있던 것)은 뒤늦게 온 설명·종류로 채운다
        if (!known.description && ev.description) known.description = ev.description
        if (!known.type && ev.type) known.type = ev.type
        // 끝난 서브가 같은 task_id로 다시 시작됨(SendMessage로 재개): 작업 중으로 되돌리고 새 호출 id의 메시지도 귀속한다
        if (ev.toolUseId && !this.subByTool.has(ev.toolUseId)) {
          this.subByTool.set(ev.toolUseId, ev.id)
          this.flushPrompt(ev.toolUseId)
        }
        if (known.status === 'running') return
        known.status = 'running'
        this.notify.snapshot()
        return
      }
      list.push({ id: ev.id, description: ev.description, type: ev.type, status: 'running', parentId: ev.parentId })
      this.providers.set(ev.id, this.providerOf(agentId))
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

  /** onlyEnded: 끝난 서브만 지우고 아직 도는 서브(백그라운드)는 목록·대화·연결을 남긴다(새 턴) */
  clearSubagents(agentId: string, onlyEnded = false): void {
    const list = this.subagents.get(agentId) ?? []
    const ids = new Set(list.filter((s) => !onlyEnded || s.status !== 'running').map((s) => s.id))
    for (const id of ids) {
      this.subItems.delete(id)
      this.providers.delete(id)
      this.echoes.delete(id)
    }
    for (const [tool, id] of this.subByTool) if (ids.has(id)) this.subByTool.delete(tool)
    const kept = list.filter((s) => !ids.has(s.id))
    if (kept.length > 0) this.subagents.set(agentId, kept)
    else this.subagents.delete(agentId)
  }

  /** 서브에이전트 표시 이름(목록과 같은 규칙: type 우선, 없으면 설명). 못 찾으면 '서브에이전트' */
  subagentLabel(agentId: string, toolUseId: string): string {
    const id = this.subByTool.get(toolUseId)
    const meta = id ? (this.subagents.get(agentId) ?? []).find((s) => s.id === id) : undefined
    return meta ? promptSender(meta, '서브에이전트') : '서브에이전트'
  }

  /** 서브에이전트 대화 한 줄을 만들어 알린다(귀속 못 하는 메시지는 버린다) */
  subItem(toolUseId: string, kind: ChatItem['kind'], text: string, tool?: string, input?: unknown, from?: string, echo = false): void {
    const id = this.subByTool.get(toolUseId)
    if (!id) return
    const list = this.subItems.get(id) ?? []
    const fromProvider = kind === 'peer' && from !== undefined ? this.providers.get(id) : undefined
    const item: ChatItem = { id: randomUUID(), ts: Date.now(), kind, text, tool, input, from, ...(fromProvider ? { fromProvider } : {}) }
    if (echo) this.echoes.set(id, [...(this.echoes.get(id) ?? []), text.trim()].slice(-20))
    list.push(item)
    if (list.length > MAX_SUB_ITEMS) list.splice(0, list.length - MAX_SUB_ITEMS)
    this.subItems.set(id, list)
    this.notify.push({ type: 'item', agentId: id, item })
  }

  /** Agent 도구 호출의 지시(prompt)를 그 서브에이전트 자신의 대화에 peer 말풍선으로 넣는다. 서브에이전트 시작 알림이 더 늦으면 그때 넣는다. */
  onAgentCall(agent: { id: string; name: string }, toolUseId: string, parentTool: string | undefined, input: unknown): void {
    const prompt = typeof input === 'object' && input !== null ? (input as Record<string, unknown>).prompt : undefined
    if (typeof prompt !== 'string' || prompt.trim() === '') return
    const parentId = parentTool ? this.subByTool.get(parentTool) : undefined
    const parent = parentId ? (this.subagents.get(agent.id) ?? []).find((s) => s.id === parentId) : undefined
    this.agentPrompts.set(toolUseId, { text: prompt, from: promptSender(parent, agent.name) })
    this.flushPrompt(toolUseId)
  }

  /**
   * SendMessage 도구 호출({to, message})을 받는 서브에이전트 대화에 peer 말풍선으로 넣는다.
   * 받는 서브가 도는 중이면 바로, 끝났으면 재개(같은 task_id의 task_started)될 때 넣는다. 이 에이전트의 서브가 아니면 무시한다.
   */
  onSendMessage(agent: { id: string; name: string }, toolUseId: string, parentTool: string | undefined, input: unknown): void {
    const o = typeof input === 'object' && input !== null ? (input as Record<string, unknown>) : {}
    if (typeof o.to !== 'string' || typeof o.message !== 'string' || o.message.trim() === '') return
    const list = this.subagents.get(agent.id) ?? []
    const target = list.find((s) => s.id === o.to)
    if (!target) return
    const parentId = parentTool ? this.subByTool.get(parentTool) : undefined
    const parent = parentId ? list.find((s) => s.id === parentId) : undefined
    const from = promptSender(parent, agent.name)
    if (target.status === 'running') {
      for (const [tool, id] of this.subByTool) if (id === target.id) return this.subItem(tool, 'peer', o.message, undefined, undefined, from, true)
    }
    this.agentPrompts.set(toolUseId, { text: o.message, from })
  }

  private flushPrompt(toolUseId: string): void {
    const p = this.agentPrompts.get(toolUseId)
    if (!p || !this.subByTool.has(toolUseId)) return
    this.agentPrompts.delete(toolUseId)
    this.subItem(toolUseId, 'peer', p.text, undefined, undefined, p.from, true)
  }

  /** 서브에이전트 하나를 고쳐 쓰고, 바뀌었으면(변경 함수가 true) 스냅샷을 보낸다 */
  setSubagent(agentId: string, subId: string | undefined, change: (s: SubagentMeta) => boolean): void {
    const sub = subId ? (this.subagents.get(agentId) ?? []).find((s) => s.id === subId) : undefined
    if (sub && change(sub)) this.notify.snapshot()
  }

  setSubEffort(agentId: string, subId: string, level: string): void {
    this.setSubagent(agentId, subId, (s) => (s.effort === level ? false : ((s.effort = level), true)))
  }

  /** 실행이 끝났는데 아직 running인 서브에이전트는 중지로 표시 */
  stopSubagents(agentId: string): void {
    const running = (this.subagents.get(agentId) ?? []).filter((s) => s.status === 'running')
    if (running.length === 0) return
    for (const s of running) s.status = 'stopped'
    this.notify.snapshot()
  }
}
