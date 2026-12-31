/**
 * 셸로 부른 다른 AI CLI의 이벤트 출력(agy·claude의 json·stream-json, codex exec --json)을 도구 호출과 답변으로 해석한다.
 * 명령이 이벤트 출력을 요청했을 때만 쓴다(AgentCliCall.events): 평문 답변에 인용된 JSON 줄을 이벤트로 오인하지 않는다.
 * 앞의 셸 출력(경로·종료 코드 등)이나 잘린 줄은 JSON이 아니거나 모양이 달라 버려진다.
 */
import type { Provider } from '../shared/types'
import { agyToolOf } from './acpMessages'
import { toolOf as codexToolOf } from './codexMessages'
import { normalizeSdkMessage } from './sdkMessages'

export type CliEntry = { kind: 'assistant'; text: string } | { kind: 'tool'; name: string; summary: string; input: unknown }

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null
const str = (v: unknown): string => (typeof v === 'string' ? v : '')

const answer = (text: string): CliEntry[] => (text.trim() ? [{ kind: 'assistant', text: text.trim() }] : [])

/** 한 줄이 통째로 JSON인 것만. 배열(claude --verbose --output-format json)은 펼친다 */
function jsonLines(text: string): Obj[] {
  return text.split('\n').flatMap((line) => {
    const t = line.trim()
    if (!t.startsWith('{') && !t.startsWith('[')) return []
    try {
      const v: unknown = JSON.parse(t)
      return (Array.isArray(v) ? v : [v]).filter(isObj)
    } catch {
      return []
    }
  })
}

/** agy 출력의 대화 id. 잘린 줄(미리보기)에서도 찾도록 줄 앞부분의 모양만 본다. 파일 경로에 쓰므로 UUID만 받는다 */
const AGY_ID = /^\s*\{(?:"event":"(?:init|step_update|result)",[^\n]*?"conversation_id":"([0-9a-f-]{36})"|\s*"conversation_id":\s*"([0-9a-f-]{36})",\s*"status")/m

/** agy 대화 기록(transcript)의 마지막 사용자 입력 뒤 응답·도구를 순서대로 */
export function agyTranscriptEntries(transcript: string): CliEntry[] {
  let out: CliEntry[] = []
  for (const step of jsonLines(transcript)) {
    if (step.type === 'USER_INPUT') out = []
    if (step.type !== 'PLANNER_RESPONSE') continue
    out.push(...answer(str(step.content)))
    for (const call of Array.isArray(step.tool_calls) ? step.tool_calls.filter(isObj) : []) {
      const args = Object.fromEntries(Object.entries(isObj(call.args) ? call.args : {}).map(([k, v]) => [k, unquote(v)]))
      out.push({ kind: 'tool', ...agyToolOf(str(call.name), args) })
    }
  }
  return out
}

/** transcript.jsonl(transcript_full이 없을 때)은 문자열 인자를 JSON 문자열로 한 번 더 감싼다 */
function unquote(v: unknown): unknown {
  if (typeof v !== 'string' || !v.startsWith('"')) return v
  try {
    const s: unknown = JSON.parse(v)
    return typeof s === 'string' ? s : v
  } catch {
    return v
  }
}

/** stdout만으로 아는 답변: json의 response, stream-json의 result 또는 마지막 agent_response의 text_delta */
function agyResponse(lines: Obj[]): string {
  const steps = new Map<unknown, string>()
  let response = ''
  for (const o of lines) {
    const r = o.event === 'result' && isObj(o.result) ? o.result : o
    if (typeof r.conversation_id === 'string' && typeof r.response === 'string') response = r.response
    const s = isObj(o.step_update) ? o.step_update : undefined
    if (s?.step_type === 'agent_response') steps.set(s.step_index, (steps.get(s.step_index) ?? '') + str(s.text_delta))
  }
  return response || ([...steps.values()].filter((t) => t.trim()).at(-1) ?? '')
}

function agy(text: string, log: (conversationId: string) => string | undefined): CliEntry[] | undefined {
  const m = AGY_ID.exec(text)
  const id = m?.[1] ?? m?.[2]
  const response = agyResponse(jsonLines(text))
  if (!id && !response) return undefined
  const transcript = id ? log(id) : undefined
  const entries = transcript ? agyTranscriptEntries(transcript) : []
  return entries.some((e) => e.kind === 'assistant') ? entries : [...entries, ...answer(response)]
}

const CODEX_TYPES: Record<string, string> = { command_execution: 'commandExecution', file_change: 'fileChange', mcp_tool_call: 'mcpToolCall', web_search: 'webSearch' }

function codex(text: string): CliEntry[] | undefined {
  const events = jsonLines(text).filter((o) => /^(thread\.started|turn\.(started|completed|failed)|item\.(started|updated|completed))$/.test(str(o.type)))
  if (events.length === 0) return undefined
  return events.flatMap((o): CliEntry[] => {
    if (o.type === 'turn.failed') return answer(isObj(o.error) ? str(o.error.message) : '')
    const item = o.item
    if (o.type !== 'item.completed' || !isObj(item)) return []
    if (item.type === 'agent_message') return answer(str(item.text))
    // exec --json 항목을 app-server 항목 모양으로 바꿔 같은 표시를 쓴다(파일 변경의 kind는 문자열이다)
    const changes = Array.isArray(item.changes) ? item.changes.filter(isObj).map((c) => ({ ...c, kind: { type: c.kind } })) : undefined
    const tool = codexToolOf({ ...item, type: CODEX_TYPES[str(item.type)], ...(changes ? { changes } : {}) })
    return tool ? [{ kind: 'tool', ...tool }] : []
  })
}

function claude(text: string): CliEntry[] | undefined {
  const messages = jsonLines(text).filter((o) => (o.type === 'system' && typeof o.subtype === 'string') || ((o.type === 'assistant' || o.type === 'user') && isObj(o.message)) || (o.type === 'result' && typeof o.subtype === 'string'))
  if (messages.length === 0) return undefined
  const out: CliEntry[] = []
  for (const msg of messages) {
    if (msg.parent_tool_use_id) continue // 그 CLI의 하위 서브 안의 메시지
    for (const ev of normalizeSdkMessage(msg)) {
      if (ev.kind === 'text') out.push(...answer(ev.text))
      else if (ev.kind === 'tool') out.push({ kind: 'tool', name: ev.name, summary: ev.summary, input: ev.input })
      else if (ev.kind === 'result') {
        // stream-json의 result는 마지막 응답과 같은 글이다
        const last = out.filter((e) => e.kind === 'assistant').at(-1)
        if (last?.text !== ev.text.trim()) out.push(...answer(ev.text))
      }
    }
  }
  return out
}

/** 이벤트 출력으로 알아보지 못하면 undefined(평문으로 보인다). agyLog: agy 대화 기록을 읽는다 */
export function readCliOutput(provider: Provider, text: string, agyLog: (conversationId: string) => string | undefined): CliEntry[] | undefined {
  if (provider === 'antigravity') return agy(text, agyLog)
  return provider === 'codex' ? codex(text) : claude(text)
}
