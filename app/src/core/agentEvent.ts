import type { UsageInfo } from '../shared/types'
import type { RawRateLimit } from './limits'

/** 세 AI의 출력을 해석한 공통 이벤트(Claude: core/sdkMessages, Codex: core/codexMessages, Antigravity: core/acpMessages 등) */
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
