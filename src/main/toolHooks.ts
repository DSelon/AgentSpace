import type { HookCallback, Options } from '@anthropic-ai/claude-agent-sdk'

/** 훅이 파일 추적기에 알리는 동작(FileService가 구현) */
export interface ToolTracker {
  onToolStart(project: string, agent: { id: string; name: string }, toolName: string, toolInput: unknown, toolUseId: string): void
  onToolEnd(toolUseId: string, ok: boolean): void
}

interface ToolHookInput {
  tool_name?: string
  tool_input?: unknown
  tool_use_id?: string
  effort?: { level?: string }
  /** 서브에이전트 안에서 발생한 호출이면 존재 */
  agent_id?: string
}

/** Agent SDK 훅 입력(PreToolUse/PostToolUse/PostToolUseFailure)을 파일 추적기 호출로 연결한다. 훅 오류가 에이전트를 막지 않도록 삼킨다. */
export function buildToolHooks(
  tracker: ToolTracker,
  project: string,
  agent: { id: string; name: string },
  onEffort?: (level: string) => void,
  onSubEffort?: (subagentId: string, level: string) => void
): NonNullable<Options['hooks']> {
  const hook =
    (fn: (input: ToolHookInput) => void): HookCallback =>
    async (input) => {
      try {
        fn(input as unknown as ToolHookInput)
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
            tracker.onToolStart(project, agent, i.tool_name, i.tool_input, i.tool_use_id)
          })
        ]
      }
    ],
    PostToolUse: [{ hooks: [hook((i) => i.tool_use_id !== undefined && tracker.onToolEnd(i.tool_use_id, true))] }],
    PostToolUseFailure: [{ hooks: [hook((i) => i.tool_use_id !== undefined && tracker.onToolEnd(i.tool_use_id, false))] }]
  }
}
