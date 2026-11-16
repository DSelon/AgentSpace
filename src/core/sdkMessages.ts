import type { RawRateLimit } from './limits'

/** Agent SDK 메시지(SDKMessage)에서 앱이 쓰는 부분만 뽑은 이벤트 */
export type AgentEvent =
  | { kind: 'init'; sessionId: string; model?: string }
  | { kind: 'title'; title: string }
  | { kind: 'delta'; text: string }
  | { kind: 'text'; text: string }
  | { kind: 'tool'; name: string; summary: string }
  | { kind: 'assistantError'; error: string }
  | { kind: 'rateLimit'; info: RawRateLimit }
  | { kind: 'result'; ok: boolean; text: string; sessionId?: string }
  | { kind: 'subagent'; phase: 'started'; id: string; description: string; type?: string }
  | { kind: 'subagent'; phase: 'ended'; id: string; status: 'completed' | 'failed' | 'stopped' }

type Obj = Record<string, unknown>

function isObj(v: unknown): v is Obj {
  return typeof v === 'object' && v !== null
}

function truncate(s: string, max: number): string {
  return s.length > max ? s.slice(0, max) + '…' : s
}

/** 도구 호출을 사람이 읽을 한 줄로 */
export function summarizeToolInput(name: string, input: unknown): string {
  if (!isObj(input)) return ''
  const pick = (key: string): string | undefined => (typeof input[key] === 'string' ? (input[key] as string) : undefined)
  const primary = pick('file_path') ?? pick('notebook_path') ?? pick('command') ?? pick('pattern') ?? pick('path') ?? pick('url')
  if (primary !== undefined) return truncate(primary, 160)
  try {
    return truncate(JSON.stringify(input), 160)
  } catch {
    return name
  }
}

/** task_updated patch.status 중 종료를 뜻하는 값 */
const TASK_END_STATUS: Record<string, 'completed' | 'failed' | 'stopped' | undefined> = { completed: 'completed', failed: 'failed', killed: 'stopped' }

const RATE_STATUSES = ['allowed', 'allowed_warning', 'rejected']

/** SDKMessage 하나를 앱 이벤트 0개 이상으로 변환. 알 수 없는 메시지는 무시. */
export function normalizeSdkMessage(msg: unknown): AgentEvent[] {
  if (!isObj(msg)) return []
  const out: AgentEvent[] = []

  switch (msg.type) {
    case 'system':
      if (msg.subtype === 'init' && typeof msg.session_id === 'string') {
        out.push({ kind: 'init', sessionId: msg.session_id, model: typeof msg.model === 'string' && msg.model ? msg.model : undefined })
      } else if (msg.subtype === 'session_title_changed' && typeof msg.title === 'string' && msg.title.trim()) {
        out.push({ kind: 'title', title: msg.title.trim() }) // /rename 등으로 세션 제목이 바뀜
      } else if (typeof msg.task_id === 'string') {
        const id = msg.task_id
        if (msg.subtype === 'task_started') {
          const type = typeof msg.subagent_type === 'string' && msg.subagent_type ? msg.subagent_type : undefined
          const isAgent = msg.task_type === 'local_agent' || type !== undefined
          if (isAgent && msg.ambient !== true && msg.skip_transcript !== true) {
            out.push({ kind: 'subagent', phase: 'started', id, description: typeof msg.description === 'string' ? msg.description : '', type })
          }
        } else if (msg.subtype === 'task_notification') {
          if (msg.status === 'completed' || msg.status === 'failed' || msg.status === 'stopped') out.push({ kind: 'subagent', phase: 'ended', id, status: msg.status })
        } else if (msg.subtype === 'task_updated' && isObj(msg.patch)) {
          const status = TASK_END_STATUS[String(msg.patch.status)]
          if (status) out.push({ kind: 'subagent', phase: 'ended', id, status })
        }
      }
      break

    case 'stream_event': {
      if (msg.parent_tool_use_id) break
      const ev = msg.event
      if (isObj(ev) && ev.type === 'content_block_delta' && isObj(ev.delta) && ev.delta.type === 'text_delta' && typeof ev.delta.text === 'string') {
        out.push({ kind: 'delta', text: ev.delta.text })
      }
      break
    }

    case 'assistant': {
      const message = msg.message
      const content = isObj(message) && Array.isArray(message.content) ? message.content : []
      const topLevel = !msg.parent_tool_use_id
      for (const block of content) {
        if (!isObj(block)) continue
        if (block.type === 'text' && topLevel && typeof block.text === 'string' && block.text.trim() !== '') {
          out.push({ kind: 'text', text: block.text })
        } else if (block.type === 'tool_use' && typeof block.name === 'string') {
          out.push({ kind: 'tool', name: block.name, summary: summarizeToolInput(block.name, block.input) })
        }
      }
      if (typeof msg.error === 'string') out.push({ kind: 'assistantError', error: msg.error })
      break
    }

    case 'rate_limit_event': {
      const info = msg.rate_limit_info
      if (isObj(info) && typeof info.status === 'string' && RATE_STATUSES.includes(info.status)) {
        out.push({
          kind: 'rateLimit',
          info: {
            status: info.status as RawRateLimit['status'],
            resetsAt: typeof info.resetsAt === 'number' ? info.resetsAt : undefined,
            utilization: typeof info.utilization === 'number' ? info.utilization : undefined,
            rateLimitType: typeof info.rateLimitType === 'string' ? info.rateLimitType : undefined
          }
        })
      }
      break
    }

    case 'result': {
      const ok = msg.subtype === 'success' && msg.is_error !== true
      let text = ''
      if (typeof msg.result === 'string') text = msg.result
      else if (Array.isArray(msg.errors)) text = msg.errors.filter((e) => typeof e === 'string').join('\n')
      out.push({ kind: 'result', ok, text, sessionId: typeof msg.session_id === 'string' ? msg.session_id : undefined })
      break
    }
  }
  return out
}
