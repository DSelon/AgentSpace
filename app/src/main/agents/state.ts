import { sameAgent } from '../../core/actor'
import type { AgentStatus, ChatItem, Provider, PushEvent } from '../../shared/types'
import type { AgentRecord, Store } from '../store'
import type { Located } from './types'

export interface Notify {
  snapshot(): void
  push(e: PushEvent): void
}

/** 대화 한 줄의 종류별 추가 정보 */
type ItemExtra = Pick<ChatItem, 'tool' | 'files' | 'images' | 'from' | 'input' | 'fromProvider' | 'fullImages' | 'callId'>

/** 에이전트의 저장 기록(이름·모델·컨텍스트·대화)과 실행 상태를 바꾸고, 바뀌었으면 저장·화면 갱신을 알린다 */
export class AgentState {
  constructor(
    readonly store: Store,
    private notify: Notify
  ) {}

  locate(agentId: string): Located {
    const loc = this.store.findAgent(agentId)
    if (!loc) throw new Error('존재하지 않는 에이전트입니다.')
    return loc
  }

  providerOf(agent: AgentRecord): Provider {
    return agent.provider ?? 'claude'
  }

  /** 대화 창에 한 줄을 남긴다 */
  item(loc: Located, kind: ChatItem['kind'], text: string, extra: ItemExtra = {}): void {
    const { tool, files, images, from, input, fromProvider, fullImages, callId } = extra
    const item = this.store.addItem(loc.agent, kind, text, tool, files, images, from, input, fromProvider, fullImages)
    if (callId) item.callId = callId // 저장은 잠시 뒤에 하므로 함께 남는다
    this.notify.push({ type: 'item', agentId: loc.agent.id, item })
  }

  /** 호출 id가 같은 도구 카드의 내용을 바꾼다(지워졌으면 아무것도 하지 않는다) */
  updateTool(loc: Located, callId: string, text: string, tool: string, input: unknown): void {
    const item = loc.agent.items.find((i) => i.callId === callId)
    if (!item) return
    Object.assign(item, { text, tool, input })
    this.store.save()
    this.notify.push({ type: 'itemUpdate', agentId: loc.agent.id, item: { ...item } })
  }

  // ---------- 실행 상태(저장하지 않음) ----------

  status(agentId: string): AgentStatus | undefined {
    return this.store.runtime.get(agentId)?.status
  }

  setStatus(agentId: string, status: AgentStatus): void {
    this.store.runtime.set(agentId, { status })
    this.notify.snapshot()
  }

  /** 권한 승인·질문 대기 표시. 실행 중일 때만 반영하며, setStatus가 runtime을 덮어쓰므로 중단·오류·종료 시 자동으로 해제된다. */
  setAwaiting(agentId: string, awaiting: boolean): void {
    const rt = this.store.runtime.get(agentId)
    if (!rt || rt.status !== 'running' || !!rt.awaiting === awaiting) return
    this.store.runtime.set(agentId, { ...rt, awaiting })
    this.notify.snapshot()
  }

  // ---------- 저장 기록 ----------

  setSession(agent: AgentRecord, sessionId: string): void {
    if (agent.sessionId === sessionId) return
    agent.sessionId = sessionId
    this.store.save()
  }

  setModel(agent: AgentRecord, model: string | undefined): void {
    if (!model || agent.model === model) return
    agent.model = model
    this.saved()
  }

  setEffort(agent: AgentRecord, effort: string): void {
    if (agent.effort === effort) return
    agent.effort = effort
    this.saved()
  }

  setContext(agent: AgentRecord, percent: number, max: number | undefined): void {
    const p = Math.round(percent)
    const m = typeof max === 'number' && max > 0 ? max : agent.contextMax
    if (agent.contextPercent === p && agent.contextMax === m) return
    agent.contextPercent = p
    agent.contextMax = m
    this.saved()
  }

  /** 세션 제목이 바뀌면(/rename) 에이전트 이름도 같게 한다 */
  setName(agent: AgentRecord, name: string): void {
    if (agent.name === name) return
    const project = this.store.findAgent(agent.id)?.project
    if (project) this.renameRecords(project, agent, name)
    agent.name = name
    this.saved()
  }

  /**
   * 이름은 문자열로도 저장되므로, 그 에이전트의 작업 기록(marks, 로그) 이름을 새 이름으로 바꾼다.
   * id 없는 예전 기록은 같은 이름의 에이전트가 더 없을 때만 그 에이전트의 것으로 본다.
   */
  private renameRecords(project: string, agent: AgentRecord, to: string): void {
    const from = agent.name
    const shared = this.store.agentsOf(project).some((a) => a.id !== agent.id && a.name === from)
    const mine = (name: string | undefined, id: string | undefined): boolean =>
      name !== undefined && (id !== undefined || !shared) && sameAgent({ agentName: from, agentId: agent.id }, { agentName: name, agentId: id })
    for (const m of Object.values(this.store.data.marks[project] ?? {})) {
      if (mine(m.lastBy, m.lastById)) m.lastBy = to
      for (const w of m.lastWorks ?? []) if (mine(w.agentName, w.agentId)) w.agentName = to
      if (m.lastWork && mine(m.lastWork.agentName, m.lastWork.agentId)) m.lastWork.agentName = to
    }
    for (const l of this.store.data.logs[project] ?? []) if (mine(l.agentName, l.agentId)) l.agentName = to
  }

  /** 저장하고 화면에 알린다 */
  saved(): void {
    this.store.save()
    this.notify.snapshot()
  }
}
