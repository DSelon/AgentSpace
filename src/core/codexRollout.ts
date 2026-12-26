/**
 * Codex rollout(대화 기록 jsonl) 한 줄에서 app-server 알림에 없는 것을 뽑는다(codex 0.172로 확인).
 * - agent_message: 에이전트 사이 메시지(받는 쪽 기록에 남는다). multi-agent v2의 본문은 암호문일 수 있다
 * - function_call: 알림에 항목이 없는 도구(collaboration.spawn_agent·send_message·followup_task·list_agents·interrupt_agent, wait)
 */

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null
const str = (v: unknown): string => (typeof v === 'string' ? v : '')

const HIDDEN = '(Codex가 암호화해 표시할 수 없음)'

/** Codex의 암호문(Fernet 토큰) */
const isCiphertext = (s: string): boolean => /^gAAAA[\w-]+={0,2}$/.test(s)

const NOTICE: Record<string, string> = { NEW_TASK: '작업 지시를 보냈습니다.', MESSAGE: '메시지를 보냈습니다.', FINAL_ANSWER: '최종 답을 보냈습니다.' }

export type RolloutEntry =
  | { type: 'message'; author: string; recipient: string; newTask: boolean; text: string }
  | { type: 'tool'; id: string; name: string; summary: string; input: Obj }
  | { type: 'output'; id: string }

/** 'Message Type: ...\nPayload:\n본문' 머리말을 벗긴 본문. 암호문이면 내용 대신 안내 */
function messageOf(p: Obj): RolloutEntry | undefined {
  const content = Array.isArray(p.content) ? p.content.filter(isObj) : []
  const head = content.filter((c) => c.type === 'input_text').map((c) => str(c.text)).join('')
  const kind = /^Message Type: (\w+)/.exec(head)?.[1] ?? 'MESSAGE'
  const at = head.indexOf('Payload:\n')
  let text = at < 0 ? '' : head.slice(at + 'Payload:\n'.length).trim()
  if (!text) {
    const enc = content.map((c) => str(c.encrypted_content)).join('')
    if (!enc) return undefined
    text = isCiphertext(enc) ? `${NOTICE[kind] ?? NOTICE.MESSAGE} 내용은 Codex가 암호화해 표시할 수 없습니다.` : enc
  }
  return { type: 'message', author: str(p.author), recipient: str(p.recipient), newTask: kind === 'NEW_TASK', text }
}

function toolOf(p: Obj): RolloutEntry | undefined {
  const name = str(p.name)
  const collab = p.namespace === 'collaboration' && name !== 'wait_agent' // wait_agent는 알림의 collabAgentToolCall로 온다
  const wait = !p.namespace && name === 'wait'
  if (!collab && !wait) return undefined
  let args: Obj = {}
  try {
    const v: unknown = JSON.parse(str(p.arguments) || '{}')
    if (isObj(v)) args = v
  } catch {
    /* 인자 없이 보인다 */
  }
  const input = Object.fromEntries(Object.entries(args).map(([k, v]) => [k, typeof v === 'string' && isCiphertext(v) ? HIDDEN : v]))
  const summary = str(input.task_name) || str(input.target) || str(input.path_prefix) || (wait ? str(input.cell_id) : '')
  return { type: 'tool', id: str(p.call_id), name, summary, input }
}

/** rollout의 response_item payload 하나 */
export function rolloutEntry(payload: unknown): RolloutEntry | undefined {
  if (!isObj(payload)) return undefined
  if (payload.type === 'agent_message') return messageOf(payload)
  if (payload.type === 'function_call') return toolOf(payload)
  if (payload.type === 'function_call_output') return { type: 'output', id: str(payload.call_id) }
  return undefined
}
