/**
 * Codex rollout(대화 기록 jsonl) 한 줄에서 app-server 알림에 없는 것을 뽑는다(codex 0.172로 확인).
 * - agent_message: 에이전트 사이 메시지(받는 쪽 기록에 남는다)
 * - function_call: 알림에 항목이 없는 도구(collaboration.spawn_agent·send_message·followup_task·list_agents·interrupt_agent, wait)
 *
 * multi-agent v2의 협업 도구는 부르는 방식이 둘이고 한 thread에 섞일 수 있다:
 * - exec 안의 JS에서 호출(앱이 여는 thread의 설정, main/codex/session): 본문이 input_text에 평문, 보낸 쪽에 function_call이 없다
 * - 모델이 직접 호출(이 설정 없이 시작한 옛 thread): 본문이 암호문(encrypted_content), 보낸 쪽에 function_call이 있다
 */

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null
const str = (v: unknown): string => (typeof v === 'string' ? v : '')

const HIDDEN = '(암호화되어 볼 수 없습니다. 이전에 시작한 대화라면 /clear 후 보입니다)'

/** Codex의 암호문(Fernet 토큰) */
const isCiphertext = (s: string): boolean => /^gAAAA[\w-]+={0,2}$/.test(s)

const NOTICE: Record<string, string> = { NEW_TASK: '작업 지시를 보냈습니다.', MESSAGE: '메시지를 보냈습니다.', FINAL_ANSWER: '최종 답을 보냈습니다.' }

export type RolloutEntry =
  /** viaExec: exec 안에서 보낸 지시·메시지라 보낸 쪽 기록에는 도구 호출이 없다 */
  | { type: 'message'; id: string; author: string; recipient: string; newTask: boolean; /** 서브가 마친 뒤 자동으로 돌려주는 답(보낸 쪽에 전송 도구 호출이 없다) */ final: boolean; viaExec: boolean; text: string }
  | { type: 'tool'; id: string; name: string; summary: string; input: Obj }
  | { type: 'output'; id: string }

/** 'Message Type: ...\nPayload:\n본문' 머리말을 벗긴 본문. 암호문이면 내용 대신 안내 */
function messageOf(p: Obj): RolloutEntry | undefined {
  const content = Array.isArray(p.content) ? p.content.filter(isObj) : []
  const head = content.filter((c) => c.type === 'input_text').map((c) => str(c.text)).join('')
  const kind = /^Message Type: (\w+)/.exec(head)?.[1] ?? 'MESSAGE'
  const at = head.indexOf('Payload:\n')
  let text = at < 0 ? '' : head.slice(at + 'Payload:\n'.length).trim()
  const viaExec = !!text && (kind === 'NEW_TASK' || kind === 'MESSAGE')
  if (!text) {
    const enc = content.map((c) => str(c.encrypted_content)).join('')
    if (!enc) return undefined
    text = isCiphertext(enc) ? `${NOTICE[kind] ?? NOTICE.MESSAGE} ${HIDDEN}` : enc
  }
  return { type: 'message', id: str(p.id), author: str(p.author), recipient: str(p.recipient), newTask: kind === 'NEW_TASK', final: kind === 'FINAL_ANSWER', viaExec, text }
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

/**
 * exec 코드에서 list_agents를 실제로 부르는지. 주석·문자열을 지운 뒤에 찾고, '/'나 따옴표가 남으면(정규식 리터럴 등으로
 * 경계를 확신할 수 없음) 부르지 않은 것으로 본다(거짓 카드보다 누락이 낫다).
 */
function callsListAgents(code: string): boolean {
  const bare = code.replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\/|'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\.|[^`\\])*`/g, ' ')
  return !/[/'"`]/.test(bare) && /\btools\.collaboration__list_agents\s*\(/.test(bare)
}

/** exec 안의 list_agents 호출. 알림도 받는 쪽 기록도 없어 호출한 코드로만 안다(인자는 해석하지 않는다) */
function execListOf(p: Obj): RolloutEntry | undefined {
  if (p.name !== 'exec' || !callsListAgents(str(p.input))) return undefined
  return { type: 'tool', id: str(p.call_id), name: 'list_agents', summary: '', input: {} }
}

/** rollout의 response_item payload 하나 */
export function rolloutEntry(payload: unknown): RolloutEntry | undefined {
  if (!isObj(payload)) return undefined
  if (payload.type === 'agent_message') return messageOf(payload)
  if (payload.type === 'function_call') return toolOf(payload)
  if (payload.type === 'custom_tool_call') return execListOf(payload)
  if (payload.type === 'function_call_output' || payload.type === 'custom_tool_call_output') return { type: 'output', id: str(payload.call_id) }
  return undefined
}
