import type { Provider } from '../shared/types'
import { agyToolOf } from './acpMessages'
import { summarizeToolInput } from './sdkMessages'
import { compactInput } from './toolDetail'

/**
 * 전송 명령 없이 호출자에게 전달되는 보고를 보낸 쪽 대화에 남기는 도구 카드. 모양은 그 AI의 전송 도구와 같다.
 */
export function sendCard(provider: Provider, to: string, message: string, toName = to): { name: string; summary: string; input: unknown } {
  // agy 표시의 요약은 본문이라 받는 쪽 이름으로 바꾼다(to가 conversationId면 toName에 이름)
  if (provider === 'antigravity') return { ...agyToolOf('send_message', { Recipient: to, Message: message }), summary: toName }
  if (provider === 'codex') return { name: 'send_message', summary: to, input: compactInput({ target: to, message }) }
  const input = { to, message }
  return { name: 'SendMessage', summary: summarizeToolInput('SendMessage', input), input: compactInput(input) }
}
