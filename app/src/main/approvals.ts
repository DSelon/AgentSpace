import type { PermissionResult, PermissionUpdate } from '@anthropic-ai/claude-agent-sdk'
import type { ApprovalDecision, ApprovalRequest } from '../shared/types'

interface Entry {
  req: ApprovalRequest
  input: Record<string, unknown>
  suggestions?: PermissionUpdate[]
  resolve(r: PermissionResult): void
}

const MAX_DETAIL = 1500
const DENY_MESSAGE = '사용자가 거부했거나 승인 요청이 취소되었습니다.'

/** 승인 요청에 보일 입력 요약. 명령·경로 같은 대표 필드를 우선하고 없으면 JSON을 줄여 보인다 */
export function describeInput(input: Record<string, unknown>): string {
  const keys = ['command', 'file_path', 'path', 'url', 'pattern', 'plan', 'description', 'query']
  const lines = keys.filter((k) => typeof input[k] === 'string' && input[k] !== '').map((k) => `${k}: ${input[k] as string}`)
  const text = lines.length > 0 ? lines.join('\n') : (JSON.stringify(input, null, 1) ?? '')
  return text.length > MAX_DETAIL ? text.slice(0, MAX_DETAIL) + '…' : text
}

/** 에이전트별 도구 승인 요청 대기열. canUseTool이 요청을 올리고, UI 응답·중단·종료가 결과를 정한다 */
export class ApprovalQueue {
  private map = new Map<string, Entry[]>()
  private seq = 0
  constructor(private onChange: (agentId: string) => void) {}

  list(agentId: string): ApprovalRequest[] {
    return (this.map.get(agentId) ?? []).map((e) => e.req)
  }

  /** canAlways: SDK 권한 제안이 없어도 '항상 허용'을 줄 수 있다(Codex: 세션 동안 허용). 이때 항상 허용의 결과에는 updatedPermissions가 빈 배열로 실린다 */
  request(agentId: string, tool: string, input: Record<string, unknown>, opts: { signal?: AbortSignal; suggestions?: PermissionUpdate[]; canAlways?: boolean; from?: string } = {}): Promise<PermissionResult> {
    return new Promise((resolve) => {
      const entry: Entry = {
        req: { id: `${agentId}:${++this.seq}`, tool, detail: describeInput(input), canAlways: opts.canAlways ?? !!opts.suggestions?.length, ...(opts.from ? { from: opts.from } : {}) },
        input,
        suggestions: opts.suggestions ?? (opts.canAlways ? [] : undefined),
        resolve
      }
      if (opts.signal?.aborted) return resolve({ behavior: 'deny', message: DENY_MESSAGE })
      const list = this.map.get(agentId) ?? []
      list.push(entry)
      this.map.set(agentId, list)
      opts.signal?.addEventListener('abort', () => this.settle(agentId, entry, { behavior: 'deny', message: DENY_MESSAGE }), { once: true })
      this.onChange(agentId)
    })
  }

  /** UI 응답. 이미 처리된 요청이면 false */
  answer(agentId: string, requestId: string, decision: ApprovalDecision): boolean {
    const entry = (this.map.get(agentId) ?? []).find((e) => e.req.id === requestId)
    if (!entry) return false
    if (decision === 'deny') this.settle(agentId, entry, { behavior: 'deny', message: DENY_MESSAGE })
    else this.settle(agentId, entry, { behavior: 'allow', updatedInput: entry.input, ...(decision === 'always' && entry.suggestions ? { updatedPermissions: entry.suggestions } : {}) })
    return true
  }

  /** 중단·제거·종료·재시작: 남은 요청을 모두 거부로 정리한다 */
  clear(agentId: string): void {
    for (const e of [...(this.map.get(agentId) ?? [])]) this.settle(agentId, e, { behavior: 'deny', message: DENY_MESSAGE })
  }

  private settle(agentId: string, entry: Entry, result: PermissionResult): void {
    const list = this.map.get(agentId)
    const i = list?.indexOf(entry) ?? -1
    if (!list || i < 0) return
    list.splice(i, 1)
    if (list.length === 0) this.map.delete(agentId)
    entry.resolve(result)
    this.onChange(agentId)
  }
}
