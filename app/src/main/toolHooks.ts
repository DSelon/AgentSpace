import type { HookCallback, Options } from '@anthropic-ai/claude-agent-sdk'

/** 훅이 파일 추적기에 알리는 동작(FileService가 구현) */
export interface ToolTracker {
  onToolStart(project: string, agent: { id: string; name: string }, toolName: string, toolInput: unknown, toolUseId: string, subId?: string): void
  onToolEnd(toolUseId: string, ok: boolean): void
}

interface ToolHookInput {
  tool_name?: string
  tool_input?: unknown
  tool_use_id?: string
  effort?: { level?: string }
  /** 이 호출 시점에 CLI가 쓰는 권한 모드 */
  permission_mode?: string
  /** 서브에이전트 안에서 발생한 호출이면 존재 */
  agent_id?: string
}

/**
 * 승인·질문 응답을 기다리는 도구 id 집합. 비어 있지 않으면 대기 중이며, 상태가 바뀔 때만 onChange를 부른다.
 * 승인 요청 UI는 canUseTool(ApprovalQueue)이 맡고 이 추적기는 표시용 보조다. 거부·실패 때 PostToolUseFailure·PermissionDenied가
 * 오지 않을 수 있으므로 agents/stream이 출력의 tool_result(is_error 포함)로도 remove한다. 실행마다 새로 만든다.
 */
export class AwaitingTracker {
  private ids = new Set<string>()
  constructor(private onChange: (waiting: boolean) => void) {}
  add(id: string | undefined): void {
    if (id === undefined || id === '') return
    const before = this.ids.size > 0
    this.ids.add(id)
    if (!before) this.onChange(true)
  }
  remove(id: string | undefined): void {
    if (id === undefined || !this.ids.delete(id)) return
    if (this.ids.size === 0) this.onChange(false)
  }
}

/** Agent SDK 훅 입력(PreToolUse/PostToolUse/PostToolUseFailure)을 파일 추적기 호출로 연결한다. 훅 오류가 에이전트를 막지 않도록 삼킨다. */
export function buildToolHooks(
  tracker: ToolTracker,
  project: string,
  agent: { id: string; name: string },
  onEffort?: (level: string) => void,
  onSubEffort?: (subagentId: string, level: string) => void,
  awaiting?: AwaitingTracker,
  /** 도구가 실행되기 전에 누가(서브면 subId) 어떤 호출을 어떤 권한 모드에서 했는지 */
  onCall?: (toolName: string, toolUseId: string, subId?: string, mode?: string) => void
): NonNullable<Options['hooks']> {
  const hook =
    (fn: (input: ToolHookInput, toolUseId?: string) => void): HookCallback =>
    async (input, toolUseId) => {
      try {
        fn(input as unknown as ToolHookInput, toolUseId)
      } catch (e) {
        console.error('hook 처리 오류', e)
      }
      return { continue: true }
    }
  return {
    PreToolUse: [
      {
        hooks: [
          hook((i) => {
            if (typeof i.tool_name !== 'string' || typeof i.tool_use_id !== 'string') return
            if (i.effort?.level) {
              if (i.agent_id) onSubEffort?.(i.agent_id, i.effort.level)
              else onEffort?.(i.effort.level)
            }
            onCall?.(i.tool_name, i.tool_use_id, i.agent_id || undefined, i.permission_mode)
            tracker.onToolStart(project, agent, i.tool_name, i.tool_input, i.tool_use_id, i.agent_id || undefined)
          })
        ]
      }
    ],
    PostToolUse: [{ hooks: [hook((i) => { awaiting?.remove(i.tool_use_id); if (i.tool_use_id !== undefined) tracker.onToolEnd(i.tool_use_id, true) })] }],
    PostToolUseFailure: [{ hooks: [hook((i) => { awaiting?.remove(i.tool_use_id); if (i.tool_use_id !== undefined) tracker.onToolEnd(i.tool_use_id, false) })] }],
    // 대기는 해당 도구의 PostToolUse·PostToolUseFailure·PermissionDenied·tool_result(agents/stream)에서만 풀린다(병렬 도구의 PreToolUse로는 풀리지 않음).
    // 권한 승인 요청·질문(AskUserQuestion 등) 대기 구간. 결정은 내리지 않고(continue) 표시만 바꾼다.
    PermissionRequest: [{ hooks: [hook((i, id) => awaiting?.add(id ?? i.tool_use_id))] }],
    PermissionDenied: [{ hooks: [hook((i, id) => awaiting?.remove(id ?? i.tool_use_id))] }]
  }
}
