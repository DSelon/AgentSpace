import { PROVIDER_LABEL } from '../../shared/providers'
import type { RelayResult } from '../bridge'
import type { AgentState } from './state'
import type { Located, Outgoing } from './types'

/** 사용자 입력 없이 에이전트끼리 연속으로 주고받을 수 있는 메시지 수(핑퐁 방지). 사용자가 메시지를 보내면 다시 센다 */
export const MAX_RELAYS = 6

/** 에이전트 간 메시지(send_to_agent, list_agents)를 앱이 중계한다 */
export class MessageRelay {
  /** 사용자 입력 없이 이어진 에이전트 간 메시지 수 */
  private count = 0
  /** '받는 에이전트 id\n보낸 이름' -> 그 이름으로 마지막에 보낸 에이전트 id(이름이 같은 에이전트에게 답장이 엇갈리지 않게) */
  private lastSenders = new Map<string, string>()

  constructor(
    private state: AgentState,
    /** 받는 에이전트에 보낸다. 바로 보내지 못해 대기열에 두었으면 true */
    private deliver: (loc: Located, out: Outgoing) => boolean
  ) {}

  /** 사용자가 개입했으니 에이전트 간 연속 메시지 수를 다시 센다 */
  resetCount(): void {
    this.count = 0
  }

  /** 답장 대상은 지금 처리하는 메시지의 발신자 기준이다(대기열에 넣은 순서가 아니다) */
  noteSender(agentId: string, from: { id: string; name: string }): void {
    this.lastSenders.set(`${agentId}\n${from.name.toLowerCase()}`, from.id)
  }

  /**
   * 같은 프로젝트의 다른 에이전트에게 사용자 입력처럼 전달하고 받는 쪽 대화 창에 peer 말풍선으로 보인다.
   * 받는 쪽이 작업 중이거나 한도로 멈춰 있으면 대기열에 둔다(한도 대기 중의 자동 재개 메시지와 섞이지 않는다).
   * 없는 이름·자기 자신·연속 MAX_RELAYS회 초과는 오류를 돌려준다.
   * 이름이 같은 에이전트가 있으면 보낸 쪽은 빼고, 최근에 그 이름으로 나에게 메시지를 보낸 에이전트를 먼저 고른다.
   */
  send(fromId: string, toName: string, message: string): RelayResult {
    const from = this.state.store.findAgent(fromId)
    if (!from) return { ok: false, text: '보낸 에이전트를 찾을 수 없습니다.' }
    const text = message.trim()
    const name = toName.trim()
    const lower = name.toLowerCase()
    const others = this.state.store.agentsOf(from.project).filter((a) => a.id !== fromId)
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
    if (this.count >= MAX_RELAYS) return { ok: false, text: `사용자 입력 없이 에이전트끼리 ${MAX_RELAYS}회 연속으로 메시지를 주고받아 멈췄습니다. 사용자가 메시지를 보내면 다시 보낼 수 있습니다.` }
    this.count++
    const loc: Located = { project: from.project, agent: target }
    const fromProvider = this.state.providerOf(from.agent)
    this.state.item(loc, 'peer', text, { from: from.agent.name, fromProvider })
    const header = `[${PROVIDER_LABEL[fromProvider]} 에이전트 '${from.agent.name}'가 보낸 메시지]`
    // 모델용 입력에만 붙는 안내(말풍선은 원문 그대로)
    const guide = `(답은 사용자에게 쓰지 말고 send_to_agent(to='${from.agent.name}')로 보내세요. 더 보낼 내용이 없으면 답하지 않습니다.)`
    const queued = this.deliver(loc, { text: `${header}\n${text}\n\n${guide}`, attachments: [], from: { id: fromId, name: from.agent.name } })
    return { ok: true, text: queued ? `'${target.name}'에게 전달했습니다. 지금 작업 중이거나 한도로 멈춰 있어 대기열에 두었습니다.` : `'${target.name}'에게 전달했습니다.` }
  }

  /** 같은 프로젝트의 모든 에이전트(이름·제공자·상태). 호출자는 "(나)"로 표시 */
  list(fromId: string): RelayResult {
    const from = this.state.store.findAgent(fromId)
    if (!from) return { ok: false, text: '호출한 에이전트를 찾을 수 없습니다.' }
    const lines = this.state.store.agentsOf(from.project).map((a) => `- ${a.name} (${PROVIDER_LABEL[this.state.providerOf(a)]}, ${this.state.status(a.id) ?? 'idle'})${a.id === fromId ? ' (나)' : ''}`)
    return { ok: true, text: lines.join('\n') }
  }
}
