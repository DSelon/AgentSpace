import { promptSender } from '../../core/promptSender'
import { sendCard } from '../../core/sendCard'
import type { Provider } from '../../shared/types'
import type { SubChats } from './chat'
import type { SubRoster } from './roster'

/** 메인 에이전트가 받는 보고: 메인 대화에 peer 말풍선으로 보인다(서브가 받는 것은 여기서 그 서브 대화에 넣는다) */
export interface CliReport {
  text: string
  from: string
  fromProvider: Provider
}

/** 보고를 보내는 서브. parentId: 받는 쪽이 서브면 그 id, provider: 보내는 서브의 AI, caller: 받는 쪽 이름 */
export interface Reporter {
  agentId: string
  subId: string
  parentId?: string
  provider: Provider
  caller: string
}

/**
 * 전송 명령 없이 끝난 서브의 답을 보고한다: 보낸 서브에 그 AI의 전송 카드, 호출자 대화에 peer.
 * 호출자가 서브면 여기서 넣고, 메인이면 메인 대화에 넣을 내용을 돌려준다. echo: 같은 보고가 tool_result로 또 오면 한 번만 보인다.
 */
export function reportToCaller(roster: SubRoster, chats: SubChats, c: Reporter, text: string, echo = false): CliReport | undefined {
  const card = sendCard(c.provider, c.caller, text)
  chats.add(c.subId, 'tool', card.summary, { tool: card.name, input: card.input })
  const list = roster.list(c.agentId)
  const from = promptSender(list.find((s) => s.id === c.subId), '서브에이전트')
  if (!list.some((s) => s.id === c.parentId)) return { text, from, fromProvider: c.provider }
  chats.add(c.parentId!, 'peer', text, { from, echo, sender: c.provider })
  return undefined
}
