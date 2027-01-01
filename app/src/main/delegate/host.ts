import type { PermissionUpdate } from '@anthropic-ai/claude-agent-sdk'
import { compactInput } from '../../core/toolDetail'
import type { ChatItem } from '../../shared/types'
import type { ApprovalQueue } from '../approvals'
import { AgentState, type Notify } from '../agents/state'
import type { Located } from '../agents/types'
import type { QuestionQueue } from '../questions'
import type { AgentRecord, Store } from '../store'
import type { SubagentTracker } from '../subagentTracker'
import type { ToolTracker } from '../toolHooks'

// 실행 하나의 AgentRecord는 저장하지 않는다. 어댑터와 StreamHandler가 메인 에이전트에 하듯 남기는 것을 여기서
// 서브 창(대화)·호출자(승인·질문·파일 표시)로 돌린다.

/** 실행의 대화·모델은 저장 기록이 아니라 서브 창에 반영한다 */
export class RunState extends AgentState {
  /** 이번 실행에서 마지막으로 쓴 답 */
  answer = ''
  /** 확인이 끝나기 전의 줄(계정 준비 안내 등). 시작하지 못하면 버려 서브에 아무것도 남기지 않는다 */
  private held: (() => void)[] | undefined = []

  constructor(
    store: Store,
    private view: Notify,
    private subs: SubagentTracker,
    private owner: string
  ) {
    super(store, view)
  }

  /** 실행 기록은 저장하지 않으므로 화면에만 알린다 */
  override saved(): void {
    this.view.snapshot()
  }

  override setSession(agent: AgentRecord, sessionId: string): void {
    agent.sessionId = sessionId
  }

  override item(loc: Located, kind: ChatItem['kind'], text: string, extra: Parameters<AgentState['item']>[3] = {}): void {
    if (kind === 'assistant') this.answer = text
    const { tool, input, from, fromProvider, callId } = extra
    const add = (): void => this.subs.runItem(loc.agent.id, kind, text, { tool, input, from, fromProvider, callId })
    if (this.held) this.held.push(add)
    else add()
  }

  /** 서브가 만들어졌다: 모아 둔 줄을 넣는다 */
  start(): void {
    const held = this.held ?? []
    this.held = undefined
    for (const add of held) add()
  }

  override updateTool(loc: Located, callId: string, text: string, tool: string, input: unknown): void {
    this.subs.runCard(loc.agent.id, callId, text, tool, compactInput(input))
  }

  /** 세션 제목은 역할 이름을 바꾸지 않는다 */
  override setName(): void {}

  override setModel(agent: AgentRecord, model: string | undefined): void {
    super.setModel(agent, model)
    if (model) this.subs.setSubagent(this.owner, agent.id, (s) => (s.model === model ? false : ((s.model = model), true)))
  }

  override setEffort(agent: AgentRecord, effort: string): void {
    super.setEffort(agent, effort)
    this.subs.setSubEffort(this.owner, agent.id, effort)
  }
}

/** '항상 허용'이 그 실행 안에서만 남는 것만 고른다: 규칙·폴더 추가를 세션 범위로(권한 모드 바꾸기는 호출자보다 넓힐 수 있어 뺀다) */
function sessionOnly(suggestions: PermissionUpdate[] | undefined): PermissionUpdate[] | undefined {
  return suggestions?.filter((s) => s.type === 'addRules' || s.type === 'addDirectories').map((s) => ({ ...s, destination: 'session' }))
}

/** 승인·질문은 호출자 에이전트의 대기열에 올린다. 실행이 끝나면(signal) 그 실행의 요청만 거부로 정리된다 */
export function runPrompts(
  approvals: Pick<ApprovalQueue, 'request'>,
  questions: Pick<QuestionQueue, 'request'>,
  run: { id: string; owner: string; role: string; signal: AbortSignal; /** '항상 허용'이 어디에 남는지 확인할 수 없는 AI는 숨긴다 */ noAlways?: boolean }
): { approvals: Pick<ApprovalQueue, 'request'>; questions: Pick<QuestionQueue, 'request'> } {
  const joined = (signal: AbortSignal | undefined): AbortSignal => (signal ? AbortSignal.any([signal, run.signal]) : run.signal)
  return {
    approvals: {
      request: (_id, tool, input, opts = {}) =>
        approvals.request(run.owner, tool, input, { ...opts, suggestions: sessionOnly(opts.suggestions), ...(run.noAlways ? { canAlways: false } : {}), signal: joined(opts.signal), from: run.role })
    },
    questions: { request: (_id, input, opts = {}) => questions.request(run.owner, input, { signal: joined(opts.signal), sub: opts.sub ?? run.id }) }
  }
}

/** 실행의 도구 호출은 호출자 에이전트의 서브(실행, 또는 그 안의 내장 서브)가 한 일로 기록한다 */
export class RunFiles implements ToolTracker {
  private open = new Set<string>()

  constructor(
    private files: ToolTracker,
    private run: { id: string; owner: { id: string; name: string } }
  ) {}

  onToolStart(project: string, _agent: { id: string; name: string }, toolName: string, toolInput: unknown, toolUseId: string, subId?: string): void {
    this.open.add(toolUseId)
    this.files.onToolStart(project, this.run.owner, toolName, toolInput, toolUseId, subId ?? this.run.id)
  }

  onToolEnd(toolUseId: string, ok: boolean): void {
    this.open.delete(toolUseId)
    this.files.onToolEnd(toolUseId, ok)
  }

  /** 실행이 끝났는데 결과가 오지 않은 호출의 '작업 중' 표시를 푼다 */
  close(): void {
    for (const id of [...this.open]) this.onToolEnd(id, false)
  }
}
