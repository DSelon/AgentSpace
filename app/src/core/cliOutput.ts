/**
 * 셸로 부른 다른 AI CLI의 이벤트 출력(agy·claude의 json·stream-json, codex exec --json)을 세션별 도구 호출과 답변으로 해석한다.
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

/** 출력에 든 CLI 실행 하나. started: AI 세션이 시작됨. prompt: 그 세션이 받은 지시(agy 기록으로만 안다) */
export interface CliSession {
  started: boolean
  /** 오류 없이 끝남 */
  ok: boolean
  prompt?: string
  entries: CliEntry[]
}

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

/** agy 출력의 대화 id(시작하지 못했으면 빈 값). 잘린 줄(미리보기)에서도 찾도록 줄 앞부분의 모양만 본다. 파일 경로에 쓰므로 UUID만 받는다 */
const AGY_ID = /^[ \t]*\{(?:"event":"(?:init|step_update|result)",[^\n]*?"conversation_id":"([0-9a-f-]{36}|)"|\s*"conversation_id":\s*"([0-9a-f-]{36}|)",\s*"status")[^\n]*/gm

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

const agyIdOf = (o: Obj): unknown => o.conversation_id ?? (isObj(o.result) ? o.result.conversation_id : undefined) ?? (isObj(o.step_update) ? o.step_update.conversation_id : undefined)

const agySucceeded = (o: Obj): boolean => (isObj(o.result) ? o.result : o).status === 'SUCCESS'

/** 기록의 마지막 사용자 입력에 든 지시 */
function agyPrompt(transcript: string): string | undefined {
  const input = jsonLines(transcript).filter((s) => s.type === 'USER_INPUT').at(-1)
  return input && /<USER_REQUEST>\n?([\s\S]*?)\n?<\/USER_REQUEST>/.exec(str(input.content))?.[1]
}

function agy(text: string, log: (conversationId: string) => string | undefined): CliSession[] {
  // 시작하지 못한 것(빈 id)은 줄마다 따로 센다(잘린 줄은 서로 같아 보인다)
  const found: string[] = []
  for (const m of text.matchAll(AGY_ID)) {
    const id = m[1] ?? m[2]!
    if (!id || !found.includes(id)) found.push(id)
  }
  const all = jsonLines(text)
  if (found.length === 0) {
    const response = agyResponse(all)
    return response ? [{ started: true, ok: all.some(agySucceeded), entries: answer(response) }] : []
  }
  return found.map((id) => {
    if (!id) return { started: false, ok: false, entries: [] }
    const mine = all.filter((o) => agyIdOf(o) === id)
    const transcript = log(id)
    // 없는 대화를 이으려는 경우처럼 id가 있어도 한 번도 돌지 않을 수 있다
    const failed = !transcript && !mine.some((o) => o.event === 'init' || o.event === 'step_update') && mine.some((o) => {
      const r = isObj(o.result) ? o.result : o
      return r.status === 'ERROR' && r.num_turns === 0
    })
    const entries = transcript ? agyTranscriptEntries(transcript) : []
    const prompt = transcript ? agyPrompt(transcript) : undefined
    return { started: !failed, ok: mine.some(agySucceeded), ...(prompt === undefined ? {} : { prompt }), entries: entries.some((e) => e.kind === 'assistant') ? entries : [...entries, ...answer(agyResponse(mine))] }
  })
}

/** begins에서 새 실행이 시작되는 것으로 줄들을 나눈다 */
function group(lines: Obj[], begins: (o: Obj, current: Obj[]) => boolean): Obj[][] {
  const out: Obj[][] = []
  for (const o of lines) {
    if (out.length === 0 || begins(o, out.at(-1)!)) out.push([o])
    else out.at(-1)!.push(o)
  }
  return out
}

/** 같은 실행의 줄을 두 번 출력한 것(head·grep 뒤 cat 등)은 하나로 본다. id를 모르는 조각은 아는 실행이 있으면 버린다 */
function unique(runs: (CliSession & { id: string })[]): CliSession[] {
  const known = runs.some((r) => r.id)
  const keys = (r: CliSession): string[] => r.entries.map((e) => JSON.stringify(e))
  const covers = (a: CliSession, b: CliSession): boolean => keys(b).every((k) => keys(a).includes(k))
  return runs
    .filter((r, i) => (!known || r.id) && !runs.some((o, j) => j !== i && o.id === r.id && r.id && covers(o, r) && (!covers(r, o) || j < i)))
    .map(({ id: _id, ...session }) => session)
}

const CODEX_TYPES: Record<string, string> = { command_execution: 'commandExecution', file_change: 'fileChange', mcp_tool_call: 'mcpToolCall', web_search: 'webSearch' }

function codex(text: string): CliSession[] {
  const events = jsonLines(text).filter((o) => /^(thread\.started|turn\.(started|completed|failed)|item\.(started|updated|completed))$/.test(str(o.type)))
  return unique(
    group(events, (o) => o.type === 'thread.started').map((run) => ({
      id: str(run.find((o) => o.type === 'thread.started')?.thread_id),
      started: true,
      ok: run.some((o) => o.type === 'turn.completed'),
      entries: codexEntries(run)
    }))
  )
}

function codexEntries(events: Obj[]): CliEntry[] {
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

function claude(text: string): CliSession[] {
  const messages = jsonLines(text).filter((o) => (o.type === 'system' && typeof o.subtype === 'string') || ((o.type === 'assistant' || o.type === 'user') && isObj(o.message)) || (o.type === 'result' && typeof o.subtype === 'string'))
  // 로그인·이어 열기 실패는 init·result를 내고도 AI를 부르지 않는다
  return unique(
    group(messages, (o, run) => (o.type === 'system' && o.subtype === 'init') || run.at(-1)!.type === 'result').map((run) => ({
      id: str(run.find((o) => o.session_id)?.session_id),
      started: !run.some((o) => o.startup_failure_reason !== undefined || o.api_error === 'no_credential'),
      ok: run.some((o) => o.type === 'result' && o.subtype === 'success' && o.is_error !== true),
      entries: claudeEntries(run)
    }))
  )
}

function claudeEntries(messages: Obj[]): CliEntry[] {
  const out: CliEntry[] = []
  for (const msg of messages) {
    if (msg.parent_tool_use_id) continue // 그 CLI의 하위 서브 안의 메시지
    for (const ev of normalizeSdkMessage(msg)) {
      if (ev.kind === 'text') out.push(...answer(ev.text))
      else if (ev.kind === 'assistantError' && ev.text) out.push(...answer(ev.text)) // 다른 CLI의 출력에서는 오류 안내도 응답이다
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

/** 출력에 든 실행들(나온 순서). 이벤트 출력으로 알아보지 못하면 빈 목록. agyLog: agy 대화 기록을 읽는다 */
export function readCliSessions(provider: Provider, text: string, agyLog: (conversationId: string) => string | undefined): CliSession[] {
  if (provider === 'antigravity') return agy(text, agyLog)
  return provider === 'codex' ? codex(text) : claude(text)
}
