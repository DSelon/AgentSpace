/** Codex app-server가 보내는 승인·질문 요청을 사용자에게 올리고, 답을 app-server의 응답 모양으로 바꾼다 */
import type { PermissionResult } from '@anthropic-ai/claude-agent-sdk'
import { isObj, type Obj } from '../../core/guards'
import { BRIDGE_SERVER } from '../bridge'

/** 승인·질문을 사용자에게 올리는 쪽(AgentManager의 대기열). 결과는 Claude와 같은 PermissionResult로 받는다 */
export interface CodexPrompter {
  approval(tool: string, input: Record<string, unknown>, opts: { canAlways: boolean }): Promise<PermissionResult>
  question(input: Record<string, unknown>): Promise<PermissionResult>
}

/** 질문 도구의 답(QuestionQueue 결과)을 Codex 응답(질문 id별 답 목록)으로 */
function answersFrom(result: PermissionResult, questions: Obj[]): Obj {
  const updated = result.behavior === 'allow' && isObj(result.updatedInput) ? result.updatedInput : undefined
  const answers = updated && isObj(updated.answers) ? updated.answers : {}
  const out: Record<string, { answers: string[] }> = {}
  for (const q of questions) {
    const text = String(q.question ?? '')
    const joined = typeof answers[text] === 'string' ? (answers[text] as string) : ''
    out[String(q.id)] = { answers: joined ? joined.split(', ').filter(Boolean) : [] }
  }
  return { answers: out }
}

/** 서버가 보낸 요청: 승인·질문은 사용자에게 올리고, 그 밖은 지원하지 않는다고 답한다 */
export async function answerServerRequest(
  prompter: CodexPrompter,
  /** 항목 id -> 승인 카드에 보일 요약(파일 변경 승인에 쓴다) */
  summaries: ReadonlyMap<string, string>,
  method: string,
  params: unknown
): Promise<unknown> {
  const p = isObj(params) ? params : {}
  switch (method) {
    case 'item/commandExecution/requestApproval': {
      const r = await prompter.approval('Bash', { command: String(p.command ?? ''), ...(p.reason ? { description: String(p.reason) } : {}) }, { canAlways: true })
      return { decision: r.behavior === 'deny' ? 'decline' : r.updatedPermissions ? 'acceptForSession' : 'accept' }
    }
    case 'item/fileChange/requestApproval': {
      const files = summaries.get(String(p.itemId ?? ''))
      const r = await prompter.approval('apply_patch', { ...(files ? { path: files } : {}), ...(p.reason ? { description: String(p.reason) } : {}) }, { canAlways: true })
      return { decision: r.behavior === 'deny' ? 'decline' : r.updatedPermissions ? 'acceptForSession' : 'accept' }
    }
    case 'item/permissions/requestApproval': {
      const perms = isObj(p.permissions) ? p.permissions : {}
      const r = await prompter.approval('permissions', { description: [p.reason, JSON.stringify(perms)].filter(Boolean).join('\n') }, { canAlways: true })
      if (r.behavior === 'deny') return { permissions: {}, scope: 'turn' }
      const granted: Obj = {}
      if (isObj(perms.network)) granted.network = perms.network
      if (isObj(perms.fileSystem)) granted.fileSystem = perms.fileSystem
      return { permissions: granted, scope: r.updatedPermissions ? 'session' : 'turn' }
    }
    case 'item/tool/requestUserInput': {
      const qs = (Array.isArray(p.questions) ? p.questions : []).filter(isObj)
      const input = {
        questions: qs.map((q) => ({
          question: String(q.question ?? ''),
          header: String(q.header ?? ''),
          multiSelect: false,
          options: (Array.isArray(q.options) ? q.options : []).filter(isObj).map((o) => ({ label: String(o.label ?? ''), description: String(o.description ?? '') }))
        }))
      }
      return answersFrom(await prompter.question(input), qs)
    }
    case 'mcpServer/elicitation/request':
      // 앱이 연 에이전트 간 메시지 도구의 호출 승인만 허용한다. 그 밖의 MCP 요청은 거절
      return p.serverName === BRIDGE_SERVER ? { action: 'accept', content: null, _meta: null } : { action: 'decline', content: null, _meta: null }
    default:
      throw new Error(`지원하지 않는 요청입니다: ${method}`)
  }
}
