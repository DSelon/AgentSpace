/** agy가 보내는 승인 요청(session/request_permission)을 사용자에게 올리고, 답을 ACP의 선택지로 바꾼다 */
import type { PermissionResult } from '@anthropic-ai/claude-agent-sdk'
import { acpToolOf } from '../../core/acpMessages'
import { isObj, str, type Obj } from '../../core/guards'
import { BRIDGE_SERVER, BRIDGE_TOOLS } from '../bridge'

/** 승인을 사용자에게 올리는 쪽(AgentManager의 대기열). 결과는 Claude와 같은 PermissionResult로 받는다 */
export interface AgyPrompter {
  approval(tool: string, input: Record<string, unknown>, opts: { canAlways: boolean }): Promise<PermissionResult>
  /** 파일 쓰기를 사용자에게 묻지 않고 허용할지 */
  allowWrite?(paths: string[]): Promise<boolean>
}

/**
 * 에이전트 간 메시지 도구(앱 소유)의 호출인지. 실제 agy의 두 형태만 인정한다: 바로 부르는 `mcp_agentspace_send_to_agent`(kind other)와
 * 늦게 불러오는 `call_mcp_tool`(kind execute, rawInput의 ServerName·ToolName). 제목은 보지 않는다(명령 문자열에 도구 이름이 있을 수 있다).
 */
function isBridgeCall(toolCall: Obj): boolean {
  const tools: readonly string[] = BRIDGE_TOOLS
  const name = str(toolCall.name)
  if (name === 'call_mcp_tool') {
    const raw = isObj(toolCall.rawInput) ? toolCall.rawInput : {}
    return str(raw.ServerName) === BRIDGE_SERVER && tools.includes(str(raw.ToolName))
  }
  return tools.some((t) => name === `mcp_${BRIDGE_SERVER}_${t}`)
}

/** rawInput.Path에 쓰는 agy의 파일 도구 */
const WRITE_TOOLS = ['write_file', 'edit_file']

/** 서버가 보낸 요청: 승인은 사용자에게 올리고, 그 밖은 지원하지 않는다고 답한다 */
export async function answerServerRequest(prompter: AgyPrompter, method: string, params: unknown): Promise<unknown> {
  if (method !== 'session/request_permission') throw new Error(`지원하지 않는 요청입니다: ${method}`)
  const p = isObj(params) ? params : {}
  const call = isObj(p.toolCall) ? p.toolCall : {}
  const options = (Array.isArray(p.options) ? p.options : []).filter(isObj)
  const pick = (...kinds: string[]): string | undefined => {
    for (const k of kinds) {
      const o = options.find((x) => x.kind === k)
      if (o && typeof o.optionId === 'string') return o.optionId
    }
    return undefined
  }
  const selected = (id: string | undefined): Obj => ({ outcome: id ? { outcome: 'selected', optionId: id } : { outcome: 'cancelled' } })
  if (isBridgeCall(call)) return selected(pick('allow_once', 'allow_always')) // 앱이 연 에이전트 간 메시지 도구는 묻지 않는다
  const target = isObj(call.rawInput) ? str(call.rawInput.Path) : ''
  if (call.kind === 'edit' && WRITE_TOOLS.includes(str(call.name)) && target && prompter.allowWrite) {
    const locations = (Array.isArray(call.locations) ? call.locations : []).filter(isObj).map((l) => str(l.path)).filter(Boolean)
    if (await prompter.allowWrite([target, ...locations])) return selected(pick('allow_once'))
  }
  const tool = acpToolOf(call)
  const r = await prompter.approval(tool.name, tool.input, { canAlways: !!pick('allow_always') })
  if (r.behavior === 'deny') return selected(pick('reject_once', 'reject_always'))
  return selected(r.updatedPermissions ? pick('allow_always', 'allow_once') : pick('allow_once', 'allow_always'))
}
