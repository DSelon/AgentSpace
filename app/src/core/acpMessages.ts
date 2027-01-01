import type { CommandInfo } from '../shared/types'
import type { AgentEvent } from './sdkMessages'
import { compactInput, toolInput } from './toolDetail'
import { callsAgentCli, shellCommandOf } from './agentCli'

type Obj = Record<string, unknown>

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null
const str = (v: unknown): string => (typeof v === 'string' ? v : '')

/** agy의 서브에이전트 도구 호출 id는 '<서브 conversationId>:<호출 id>'다(상위 호출은 접두사가 없다) */
const SUB_CALL = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}):./i

/**
 * agy의 MCP 도구 호출은 Codex의 mcpToolCall처럼 '서버.도구' 이름과 도구 인자로 보인다. agy가 덧붙이는 toolSummary·toolAction은 뺀다.
 * 늦게 불러온 도구는 call_mcp_tool(kind execute), 바로 부르는 앱 도구는 mcp_agentspace_<도구>로 온다.
 */
function mcpCallOf(name: string, raw: Obj): { name: string; args: Obj } | undefined {
  if (name === 'call_mcp_tool') return { name: `${str(raw.ServerName)}.${str(raw.ToolName)}`, args: isObj(raw.Arguments) ? raw.Arguments : {} }
  if (!name.startsWith('mcp_agentspace_')) return undefined
  const { toolSummary: _s, toolAction: _a, ...args } = raw
  return { name: `agentspace.${name.slice('mcp_agentspace_'.length)}`, args }
}

/** ACP ToolCall(또는 승인 요청의 toolCall)을 앱의 도구 표시 이름·요약·입력으로. Claude 도구 이름을 써서 아이콘·diff·파일 표시를 함께 쓴다 */
export function acpToolOf(tool: Obj): { name: string; summary: string; input: Record<string, unknown> } {
  const raw = isObj(tool.rawInput) ? tool.rawInput : {}
  const mcp = mcpCallOf(str(tool.name), raw)
  if (mcp) return { name: mcp.name, summary: JSON.stringify(mcp.args).slice(0, 160), input: compactInput(mcp.args) as Record<string, unknown> }
  const title = str(tool.title)
  const locations = Array.isArray(tool.locations) ? tool.locations.filter(isObj) : []
  const content = Array.isArray(tool.content) ? tool.content.filter(isObj) : []
  const diff = content.find((c) => c.type === 'diff')
  const path = str(diff?.path) || str(locations[0]?.path) || str(raw.file_path) || str(raw.path) || str(raw.Path) || str(raw.AbsolutePath) || str(raw.TargetFile)
  switch (str(tool.kind)) {
    case 'execute': {
      const command = str(raw.command) || str(raw.CommandLine) || title
      return { name: 'Bash', summary: command, input: { command, ...(title && title !== command ? { description: title } : {}) } }
    }
    case 'edit': {
      if (diff && typeof diff.newText === 'string') {
        const created = diff.oldText === null || diff.oldText === undefined
        return created
          ? { name: 'Write', summary: path, input: { file_path: path, content: diff.newText } }
          : { name: 'Edit', summary: path, input: { file_path: path, old_string: str(diff.oldText), new_string: diff.newText } }
      }
      return { name: 'Edit', summary: path || title, input: { file_path: path } }
    }
    case 'read':
      return { name: 'Read', summary: path || title, input: { file_path: path } }
    case 'delete':
      return { name: 'Delete', summary: path || title, input: { path } }
    case 'move':
      return { name: 'Move', summary: title || path, input: compactInput(raw) as Record<string, unknown> }
    case 'search':
      return { name: 'Search', summary: str(raw.pattern) || str(raw.query) || title, input: compactInput(raw) as Record<string, unknown> }
    case 'fetch':
      return { name: 'WebFetch', summary: str(raw.url) || title, input: { url: str(raw.url) || title } }
    default: {
      // agy의 toolSummary·toolAction은 인자가 아니다
      const { toolSummary: _s, toolAction: _a, ...args } = raw
      const main = str(args.Role) || str(args.Name) || str(args.Prompt) || str(args.Message) || str(args.Recipient) || str(args.Action) || str(args.ServerName)
      return { name: str(tool.name) || title || 'tool', summary: (main || JSON.stringify(args)).slice(0, 160), input: toolInput(str(tool.name), args) as Record<string, unknown> }
    }
  }
}

/** agy가 도구를 실행하지 않고 돌려주는 안내(agy 1.6.7 acp) */
export const AGY_NOT_RUN = /^(permission check failed|invalid arguments:)/

const AGY_KINDS: Record<string, string> = { read_file: 'read', write_file: 'edit', edit_file: 'edit', run_command: 'execute', search_web: 'search' }

/** agy 대화 기록(transcript)의 tool_calls 하나를 ACP 호출과 같은 표시로 */
export function agyToolOf(name: string, args: Obj): { name: string; summary: string; input: Record<string, unknown> } {
  const newText = name === 'write_file' ? args.Content : name === 'edit_file' ? args.Replacement : undefined
  const content = typeof newText === 'string' ? [{ type: 'diff', path: str(args.Path), oldText: name === 'edit_file' ? str(args.Target) : null, newText }] : []
  return acpToolOf({ name, kind: AGY_KINDS[name] ?? 'other', rawInput: args, content })
}

/** ACP AvailableCommand 목록을 슬래시 메뉴 항목으로 */
export function acpCommands(list: unknown): CommandInfo[] {
  if (!Array.isArray(list)) return []
  return list.filter(isObj).flatMap((c) => {
    const name = str(c.name).replace(/^\//, '')
    if (!name) return []
    const input = isObj(c.input) ? c.input : undefined
    return [{ name, description: str(c.description).split('\n')[0], argumentHint: str(input?.hint) }]
  })
}

/**
 * ACP session/update 알림을 앱 이벤트로 바꾼다. 응답 텍스트는 조각(delta)으로 내보내고, 도구 호출이 오거나 턴이 끝나면 모아서 하나의 text로 확정한다.
 */
export class AcpNormalizer {
  private buffer = ''
  /** 이미 시작 이벤트를 낸 도구 호출 id(완료 갱신이 시작보다 먼저 오는 일을 막는다) */
  private tools = new Set<string>()
  /** 다른 AI CLI를 부르는 셸 호출 id(끝나면 출력을 함께 낸다) */
  private clis = new Set<string>()

  /** 쌓인 응답 텍스트를 text 이벤트로 확정한다 */
  flush(): AgentEvent[] {
    const text = this.buffer
    this.buffer = ''
    return text.trim() ? [{ kind: 'text', text }] : []
  }

  /** 턴이 끝났을 때: 남은 텍스트를 확정하고 도구 목록을 비운다 */
  endTurn(): AgentEvent[] {
    const out = this.flush()
    this.tools.clear()
    this.clis.clear()
    return out
  }

  /** session/update의 update 객체 하나 */
  handle(update: unknown): AgentEvent[] {
    if (!isObj(update)) return []
    switch (update.sessionUpdate) {
      case 'agent_message_chunk': {
        const c = update.content
        const text = isObj(c) && c.type === 'text' ? str(c.text) : ''
        if (!text) return []
        this.buffer += text
        return [{ kind: 'delta', text }]
      }
      case 'tool_call': {
        const id = str(update.toolCallId)
        if (!id) return []
        const sub = SUB_CALL.exec(id)?.[1]
        const out = sub ? [] : this.flush() // 서브의 호출은 상위가 쓰는 중인 응답을 끊지 않는다
        const t = acpToolOf(update)
        this.tools.add(id)
        const command = shellCommandOf(t.name, t.input)
        if (command && callsAgentCli(command)) this.clis.add(id)
        out.push({ kind: 'tool', name: t.name, summary: t.summary, input: t.input, id, ...(sub ? { sub } : {}) })
        out.push(...this.finished(id, update))
        return out
      }
      case 'tool_call_update': {
        const id = str(update.toolCallId)
        return id && this.tools.has(id) ? this.finished(id, update) : []
      }
      case 'usage_update': {
        const used = update.used
        const size = update.size
        return typeof used === 'number' && used > 0 ? [{ kind: 'context', tokens: used, ...(typeof size === 'number' && size > 0 ? { max: size } : {}) }] : []
      }
      default:
        return [] // 추론(agent_thought_chunk), 계획(plan), 재생 중 사용자 메시지, 모드·명령 갱신은 세션이 따로 다룬다
    }
  }

  private finished(id: string, update: Obj): AgentEvent[] {
    const status = update.status
    if (status !== 'completed' && status !== 'failed') return []
    this.tools.delete(id)
    if (!this.clis.delete(id)) return [{ kind: 'toolResult', id, ok: status === 'completed' }]
    // 거절·잘못된 인자는 실행되지 않았다(실행한 명령의 rawOutput은 객체다)
    if (status === 'failed' && AGY_NOT_RUN.test(str(update.rawOutput))) return [{ kind: 'toolResult', id, ok: false, notRun: true }]
    // agy는 종료 코드가 0이 아니어도 completed다
    const raw = isObj(update.rawOutput) ? update.rawOutput : {}
    const ok = status === 'completed' && (typeof raw.exit_code !== 'number' || raw.exit_code === 0)
    return [{ kind: 'shellOutput', id, text: str(raw.output) }, { kind: 'toolResult', id, ok }]
  }
}
