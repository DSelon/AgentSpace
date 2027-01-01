/** 앱이 모든 제공자 에이전트에 노출하는 MCP 서버·도구 이름(main/bridge가 서버를 만든다) */
export const BRIDGE_SERVER = 'agentspace'
export const RUN_TOOL = 'run_subagent'
export const WAIT_TOOL = 'wait_subagent'

/** 앱의 도구 말풍선·파일 추적에 오는 서브에이전트 호출 도구의 이름: Claude는 mcp__agentspace__…, Codex·agy는 agentspace.… */
const SUBAGENT_CALLS: ReadonlySet<string> = new Set([RUN_TOOL, WAIT_TOOL].flatMap((t) => [`mcp__${BRIDGE_SERVER}__${t}`, `${BRIDGE_SERVER}.${t}`]))

export const isSubagentCall = (toolName: string): boolean => SUBAGENT_CALLS.has(toolName)
