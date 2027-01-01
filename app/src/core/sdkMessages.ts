import type { UsageInfo } from '../shared/types'
import type { RawRateLimit } from './limits'
import { toolInput } from './toolDetail'

/** Agent SDK 메시지(SDKMessage)에서 앱이 쓰는 부분만 뽑은 이벤트 */
export type AgentEvent =
  | { kind: 'init'; sessionId: string; model?: string; effort?: string }
  /** Antigravity에 실제로 적용된 모델(강도를 뺀 id)과 추론 강도 */
  | { kind: 'modelConfig'; model: string; effort?: string }
  | { kind: 'title'; title: string }
  /** sub: 서브에이전트 안의 메시지면 그것을 띄운 도구 호출 id(task_started.tool_use_id) */
  | { kind: 'delta'; text: string; sub?: string }
  /** 응답의 출력 토큰 수(응답 하나 안에서 누적). start: 새 응답이 시작됨. sub: 서브에이전트 안의 응답이면 그것을 띄운 도구 호출 id */
  | { kind: 'outTokens'; tokens: number; start?: boolean; sub?: string }
  | { kind: 'text'; text: string; sub?: string }
  /** passive: 대화 기록 파일에서 뒤늦게 읽은 호출(표시만). silent: 기록에서 이미 보인 호출(파일 추적에만 쓴다) */
  | { kind: 'tool'; name: string; summary: string; input?: unknown; sub?: string; id?: string; passive?: boolean; silent?: boolean }
  /** 셸 도구의 출력(다른 AI CLI 실행의 응답으로 쓴다). background: 백그라운드로 넘긴 작업 id(Claude) */
  | { kind: 'shellOutput'; id: string; text: string; background?: string }
  /** (Claude) 백그라운드 셸 작업이 끝남. outputFile에 그 출력이 있다 */
  | { kind: 'shellDone'; taskId: string; status: 'completed' | 'failed' | 'stopped'; outputFile: string }
  /** 이미 낸 passive 도구 카드(id)를 뒤늦게 안 내용으로 바꾼다(Codex: 받는 쪽이 읽은 메시지 본문) */
  | { kind: 'toolUpdate'; id: string; name: string; summary: string; input: unknown; sub?: string }
  /** 도구 결과(is_error 포함)가 돌아옴: 해당 호출은 끝난 것 */
  | { kind: 'toolResult'; id: string; /** 도구가 실패·거절됐으면 false(Claude: tool_result.is_error, Codex: 항목 상태) */ ok?: boolean; /** 거절 등으로 실행되지 않았음이 확실하다 */ notRun?: boolean }
  /** 다른 에이전트가 SendMessage로 보낸 메시지(user 메시지의 origin.kind === 'peer'). sub: 서브에이전트 안에서 받은 것이면 그것을 띄운 도구 호출 id */
  /** unique: 기록에서 한 번씩 읽은 메시지라 같은 본문이어도 거르지 않는다 */
  | { kind: 'peer'; from: string; text: string; sub?: string; fromTool?: string; unique?: boolean }
  | { kind: 'subModel'; sub: string; model: string; effort?: string }
  /** 목록에 먼저 등록한 서브의 이름이 뒤늦게 옴. 비어 있는 값만 채우고 상태는 바꾸지 않는다 */
  | { kind: 'subName'; sub: string; description: string; type?: string; parentId?: string }
  /** 서브 안 메시지의 agent_id(그 서브의 task_id, 재개해도 같다)와 그 메시지의 parent_tool_use_id(sub). 같은 메시지의 다른 이벤트보다 먼저 낸다 */
  | { kind: 'subLink'; sub: string; agentId: string }
  /** text: CLI가 만든 합성 메시지(model '<synthetic>')의 오류 안내. 답변이 아니라 결과 줄에서 한 번만 알린다(rate_limit 제외) */
  | { kind: 'assistantError'; error: string; text?: string }
  | { kind: 'rateLimit'; info: RawRateLimit }
  | { kind: 'result'; ok: boolean; text: string; sessionId?: string }
  /** 최상위 assistant 메시지의 입력 토큰 합(input + cache_read + cache_creation) = 지금 컨텍스트가 차지하는 양 */
  | { kind: 'usage'; tokens: number }
  | { kind: 'subagent'; phase: 'started'; id: string; description: string; type?: string; toolUseId?: string; parentId?: string }
  | { kind: 'subagent'; phase: 'ended'; id: string; status: 'completed' | 'failed' | 'stopped'; report?: string }
  /** 살아 있는 백그라운드 서브에이전트(local_agent, ambient 제외) 전체(교체 의미). 상위 턴이 끝난 뒤에도 돈다. 셸(local_bash) 등은 dev 서버처럼 오래 살 수 있어 뺀다 */
  | { kind: 'backgroundAgents'; ids: string[] }
  /** (Codex) 계정 사용량 갱신. 이미 퍼센트·ms로 정규화된 값이다 */
  | { kind: 'usageInfo'; usage: UsageInfo }
  /** (Codex) 사용량 한도에 도달했다. resetsAt: 초기화 시각(ms), 모르면 없음 */
  | { kind: 'limitReached'; resetsAt?: number }
  /** (Codex) 컨텍스트가 차지하는 토큰과 윈도우 크기 */
  | { kind: 'context'; tokens: number; max?: number }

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

/** 서브에이전트 안에서 나온 메시지면 그것을 띄운 도구 호출 id */
function subOf(msg: Obj): string | undefined {
  return typeof msg.parent_tool_use_id === 'string' && msg.parent_tool_use_id ? msg.parent_tool_use_id : undefined
}

/** 서브 안 메시지면 호출 id와 서브 id(agent_id)의 연결. 재개된 서브의 메시지는 앱이 모르는 처음 Agent 호출 id로 올 수 있다 */
function linkOf(msg: Obj): AgentEvent[] {
  const sub = subOf(msg)
  return sub && typeof msg.agent_id === 'string' && msg.agent_id ? [{ kind: 'subLink', sub, agentId: msg.agent_id }] : []
}

/** user 메시지 본문(문자열 또는 text 블록들)을 하나의 문자열로 */
function userText(msg: Obj): string {
  const message = msg.message
  const content = isObj(message) ? message.content : undefined
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.map((b) => (isObj(b) && b.type === 'text' && typeof b.text === 'string' ? b.text : '')).join('')
}

/** <teammate-message ...>본문</teammate-message> 봉투를 벗긴다(없으면 그대로) */
function stripEnvelope(text: string): string {
  const m = /^\s*<teammate-message\b[^>]*>([\s\S]*?)<\/teammate-message>\s*$/.exec(text)
  return (m ? m[1] : text).trim()
}

/** 다른 에이전트가 보낸 메시지면 peer 이벤트. 발신자 표시 이름(name) → 주소(from) 순으로 쓴다. */
function peerOf(msg: Obj): AgentEvent | undefined {
  const origin = msg.origin
  if (!isObj(origin) || origin.kind !== 'peer') return undefined
  const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')
  const from = str(origin.name) || str(origin.from) || '알 수 없음'
  const raw = typeof origin.body === 'string' && origin.body.trim() ? origin.body.trim() : stripEnvelope(userText(msg))
  const text = handbackReport(raw) || raw // 서브에이전트 보고 머리말은 본문만 표시
  const sub = subOf(msg)
  return text ? { kind: 'peer', from, text, ...(sub ? { sub } : {}) } : undefined
}

const HANDBACK_MARK = '[Subagent hand-back]'
const REPORT_MARK = 'The report follows:'

/** tool_result.content(문자열 또는 text 블록들)를 하나의 문자열로 */
function resultText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.map((b) => (isObj(b) && b.type === 'text' && typeof b.text === 'string' ? b.text : '')).join('')
}

/** 서브에이전트 보고(Handback) tool_result 텍스트에서 보고 본문만 뽑는다: 프레임·들여쓰기·agentId 줄·usage 블록 제거 */
function handbackReport(text: string): string {
  const t = text.trimStart()
  if (!t.startsWith(HANDBACK_MARK)) return ''
  const at = t.indexOf(REPORT_MARK)
  if (at < 0) return ''
  const body = t
    .slice(at + REPORT_MARK.length)
    .replace(/<usage>[\s\S]*?<\/usage>/, '')
    .replace(/\r?\nagentId:[^\n]*/, '')
  return body
    .split('\n')
    .map((l) => (l.startsWith('  ') ? l.slice(2) : l))
    .join('\n')
    .trim()
}

/**
 * 도구가 실행되지 않고 돌아온 결과(Claude Code 2.1.355의 실제 문구, 마지막은 앱의 승인 거절). 'Exit code N'은 실행된 것이고,
 * 중단 안내와 병렬 호출 취소는 실행 여부를 알 수 없다.
 */
const NOT_RUN = /^(<tool_use_error>(?!Cancelled|Sibling)|Permission for this (command|action) was denied|Permission to use \w+ [\s\S]*has been denied|PreToolUse:\w+ hook error|The user doesn't want to proceed with this tool use|사용자가 거부했거나 승인 요청이 취소되었습니다\.$)/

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
      } else if (msg.subtype === 'background_tasks_changed' && Array.isArray(msg.tasks)) {
        const ids = msg.tasks.filter((t) => isObj(t) && typeof t.task_id === 'string' && t.task_type === 'local_agent' && t.ambient !== true).map((t) => (t as Obj).task_id as string)
        out.push({ kind: 'backgroundAgents', ids })
      } else if (typeof msg.task_id === 'string') {
        const id = msg.task_id
        if (msg.subtype === 'task_started') {
          const type = typeof msg.subagent_type === 'string' && msg.subagent_type ? msg.subagent_type : undefined
          const isAgent = msg.task_type === 'local_agent' || type !== undefined
          // 백그라운드 셸: 도구 호출과 작업 id를 잇는다(서브의 tool_result에는 tool_use_result가 없어 여기서만 구조로 온다)
          if (msg.task_type === 'local_bash' && msg.is_backgrounded === true && typeof msg.tool_use_id === 'string') {
            out.push({ kind: 'shellOutput', id: msg.tool_use_id, text: '', background: id })
          }
          if (isAgent && msg.ambient !== true && msg.skip_transcript !== true) {
            out.push({
              kind: 'subagent',
              phase: 'started',
              id,
              description: typeof msg.description === 'string' ? msg.description : '',
              type,
              toolUseId: typeof msg.tool_use_id === 'string' ? msg.tool_use_id : undefined,
              parentId: typeof msg.parent_task_id === 'string' ? msg.parent_task_id : undefined
            })
          }
        } else if (msg.subtype === 'task_notification') {
          if (msg.status === 'completed' || msg.status === 'failed' || msg.status === 'stopped') {
            // 중첩 서브에이전트의 SubagentHandback 보고는 스트림에서 이 알림의 handback_report로만 온다
            const hb = isObj(msg.handback_report) && typeof msg.handback_report.text === 'string' ? msg.handback_report.text.trim() : ''
            const report = msg.handback === 'send' || msg.handback === 'flagged' ? hb : ''
            if (typeof msg.output_file === 'string' && msg.output_file && String(msg.summary).startsWith('Background command')) {
              out.push({ kind: 'shellDone', taskId: id, status: msg.status, outputFile: msg.output_file })
            }
            out.push({ kind: 'subagent', phase: 'ended', id, status: msg.status, ...(report ? { report } : {}) })
          }
        } else if (msg.subtype === 'task_updated' && isObj(msg.patch)) {
          const status = TASK_END_STATUS[String(msg.patch.status)]
          if (status) out.push({ kind: 'subagent', phase: 'ended', id, status })
        }
      }
      break

    case 'stream_event': {
      const sub = subOf(msg)
      const ev = msg.event
      if (isObj(ev) && ev.type === 'content_block_delta' && isObj(ev.delta) && ev.delta.type === 'text_delta' && typeof ev.delta.text === 'string') {
        out.push(sub ? { kind: 'delta', text: ev.delta.text, sub } : { kind: 'delta', text: ev.delta.text })
      } else if (isObj(ev) && (ev.type === 'message_start' || ev.type === 'message_delta')) {
        const u = ev.type === 'message_start' && isObj(ev.message) ? ev.message.usage : ev.usage
        const tokens = isObj(u) && typeof u.output_tokens === 'number' ? u.output_tokens : 0
        const e: AgentEvent = ev.type === 'message_start' ? { kind: 'outTokens', tokens, start: true } : { kind: 'outTokens', tokens }
        out.push(sub ? { ...e, sub } : e)
      }
      break
    }

    case 'user': {
      out.push(...linkOf(msg))
      const peer = peerOf(msg)
      if (peer) {
        out.push(peer)
        break
      }
      const message = msg.message
      const content = isObj(message) && Array.isArray(message.content) ? message.content : []
      const sub = subOf(msg)
      for (const block of content) {
        if (!isObj(block) || block.type !== 'tool_result' || typeof block.tool_use_id !== 'string') continue
        if (block.is_error === true && NOT_RUN.test(resultText(block.content))) {
          out.push({ kind: 'toolResult', id: block.tool_use_id, ok: false, notRun: true })
          continue
        }
        // Bash·PowerShell 결과(stdout이 있거나 종료 코드 오류). 백그라운드 실행은 작업 id가 함께 온다.
        // 서브 안의 결과에는 tool_use_result가 없어 글(Bash 결과의 모양)이면 도구를 가리지 않고 낸다(CLI를 부른 호출만 쓰인다)
        const run = msg.tool_use_result
        const shell = isObj(run) && typeof run.stdout === 'string'
        const subText = !!sub && typeof block.content === 'string' && block.content !== '' && !handbackReport(block.content)
        const body = shell || subText || block.is_error === true ? resultText(block.content) : ''
        if (shell || subText || body.startsWith('Exit code')) {
          const background = isObj(run) && typeof run.backgroundTaskId === 'string' ? run.backgroundTaskId : sub ? /^Command running in background with ID: (\w+)/.exec(body)?.[1] : undefined
          out.push({ kind: 'shellOutput', id: block.tool_use_id, text: body, ...(background ? { background } : {}) })
        }
        out.push(block.is_error === true ? { kind: 'toolResult', id: block.tool_use_id, ok: false } : { kind: 'toolResult', id: block.tool_use_id })
        // 서브에이전트 안에서 하위 서브의 보고가 돌아옴: origin 없이 tool_result로 온다
        const report = sub ? handbackReport(resultText(block.content)) : ''
        if (sub && report) out.push({ kind: 'peer', from: '', text: report, sub, fromTool: block.tool_use_id })
      }
      break
    }

    case 'assistant': {
      out.push(...linkOf(msg))
      const message = msg.message
      const content = isObj(message) && Array.isArray(message.content) ? message.content : []
      const sub = subOf(msg)
      if (sub && isObj(message) && typeof message.model === 'string' && message.model) out.push({ kind: 'subModel', sub, model: message.model })
      if (!sub && isObj(message) && message.model === '<synthetic>' && typeof msg.error === 'string' && msg.error !== 'rate_limit') {
        out.push({ kind: 'assistantError', error: msg.error, text: resultText(content) })
        break
      }
      for (const block of content) {
        if (!isObj(block)) continue
        if (block.type === 'text' && typeof block.text === 'string' && block.text.trim() !== '') {
          out.push(sub ? { kind: 'text', text: block.text, sub } : { kind: 'text', text: block.text })
        } else if (block.type === 'tool_use' && typeof block.name === 'string') {
          const ev: AgentEvent = { kind: 'tool', name: block.name, summary: summarizeToolInput(block.name, block.input), input: toolInput(block.name, block.input), ...(typeof block.id === 'string' ? { id: block.id } : {}) }
          out.push(sub ? { ...ev, sub } : ev)
        }
      }
      if (!sub && isObj(message) && isObj(message.usage)) {
        const u = message.usage
        const n = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
        const tokens = n(u.input_tokens) + n(u.cache_read_input_tokens) + n(u.cache_creation_input_tokens)
        if (tokens > 0) out.push({ kind: 'usage', tokens })
      }
      if (typeof msg.error === 'string' && !sub) out.push({ kind: 'assistantError', error: msg.error })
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
