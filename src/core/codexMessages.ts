import type { AgentEvent } from './sdkMessages'
import { codexLimitState, usageFromCodex, type CodexRateLimits } from './codexUsage'
import { compactInput } from './toolDetail'

type Obj = Record<string, unknown>

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null
const str = (v: unknown): string => (typeof v === 'string' ? v : '')

/** 사용량 한도(구독 한도)에 도달했음을 뜻하는 CodexErrorInfo. rateLimitExceeded는 잠깐의 요청 제한이라 한도로 보지 않는다 */
const LIMIT_ERRORS = new Set(['usageLimitExceeded', 'sessionBudgetExceeded'])

export function isLimitError(info: unknown): boolean {
  return typeof info === 'string' && LIMIT_ERRORS.has(info)
}

const AGENT_STATE_END: Record<string, 'completed' | 'failed' | 'stopped' | undefined> = {
  completed: 'completed',
  errored: 'failed',
  notFound: 'failed',
  interrupted: 'stopped',
  shutdown: 'stopped'
}

/** 이미지 생성 도구 카드 이름. 대화 창이 이 이름의 카드에서 savedPath 이미지를 보여 준다 */
export const IMAGE_GENERATION = 'ImageGeneration'

/** imageGeneration 항목의 실패 사유(ImageGenerationFailure) 한 줄 */
function imageFailure(item: Obj): string | undefined {
  if (isObj(item.failure)) return item.failure.type === 'usageLimitExceeded' ? '이미지 생성 한도 초과' : str(item.failure.type) || '이미지 생성 실패'
  return /fail|error|declin/i.test(str(item.status)) ? '이미지 생성 실패' : undefined
}

/** 도구 항목을 (표시 이름, 한 줄 요약, 입력)으로. 도구가 아닌 항목(메시지, 추론 등)은 undefined */
function toolOf(item: Obj): { name: string; summary: string; input: unknown } | undefined {
  switch (item.type) {
    case 'commandExecution':
      return { name: 'Bash', summary: str(item.command), input: { command: str(item.command) } }
    case 'fileChange': {
      const changes = Array.isArray(item.changes) ? item.changes.filter(isObj) : []
      const paths = changes.map((c) => str(c.path)).filter(Boolean)
      return { name: 'apply_patch', summary: paths.join(', '), input: compactInput({ changes: changes.map((c) => ({ path: str(c.path), kind: isObj(c.kind) ? str(c.kind.type) : '' })) }) }
    }
    case 'mcpToolCall':
      return { name: `${str(item.server)}.${str(item.tool)}`, summary: JSON.stringify(item.arguments ?? {}).slice(0, 160), input: compactInput(item.arguments) }
    case 'dynamicToolCall':
      return { name: str(item.tool), summary: JSON.stringify(item.arguments ?? {}).slice(0, 160), input: compactInput(item.arguments) }
    case 'webSearch':
      return { name: 'WebSearch', summary: str(item.query), input: { query: str(item.query) } }
    case 'imageView':
      return { name: 'ImageView', summary: str(item.path), input: { path: str(item.path) } }
    case 'imageGeneration':
      return { name: IMAGE_GENERATION, summary: str(item.revisedPrompt).slice(0, 160) || '생성 중', input: { status: str(item.status) } }
    case 'collabAgentToolCall':
      return { name: str(item.tool) || 'collab', summary: str(item.prompt).slice(0, 160), input: compactInput({ prompt: item.prompt, model: item.model }) }
    default:
      return undefined
  }
}

/**
 * Codex app-server 알림을 앱 이벤트로 바꾼다. 서브에이전트(다른 thread)의 이벤트는 sub에 thread id를 붙인다.
 * thread id가 서브에이전트의 id이자 귀속 키다(SubagentTracker의 toolUseId 자리).
 */
export class CodexNormalizer {
  /** 메인 thread id. thread/start·resume 응답으로 정해진다 */
  mainThreadId: string | undefined
  private children = new Set<string>()

  /** threadId가 메인이면 undefined(최상위), 알려진 서브에이전트면 그 id, 모르는 thread면 null(무시) */
  private subOf(threadId: unknown): string | undefined | null {
    if (typeof threadId !== 'string' || threadId === this.mainThreadId || this.mainThreadId === undefined) return undefined
    return this.children.has(threadId) ? threadId : null
  }

  handle(method: string, params: unknown): AgentEvent[] {
    if (!isObj(params)) return []
    switch (method) {
      case 'thread/started':
        return this.threadStarted(params)
      case 'item/agentMessage/delta': {
        const sub = this.subOf(params.threadId)
        if (sub === null || !str(params.delta)) return []
        return [sub ? { kind: 'delta', text: str(params.delta), sub } : { kind: 'delta', text: str(params.delta) }]
      }
      case 'item/started':
        return this.itemStarted(params)
      case 'item/completed':
        return this.itemCompleted(params)
      case 'turn/completed':
        return this.turnCompleted(params)
      case 'error':
        return params.willRetry !== true && isObj(params.error) && isLimitError(params.error.codexErrorInfo) && this.subOf(params.threadId) === undefined ? [{ kind: 'limitReached' }] : []
      case 'thread/tokenUsage/updated': {
        if (this.subOf(params.threadId) !== undefined || !isObj(params.tokenUsage)) return []
        const last = params.tokenUsage.last
        const tokens = isObj(last) && typeof last.totalTokens === 'number' ? last.totalTokens : 0
        const max = typeof params.tokenUsage.modelContextWindow === 'number' ? params.tokenUsage.modelContextWindow : undefined
        return tokens > 0 ? [{ kind: 'context', tokens, ...(max ? { max } : {}) }] : []
      }
      case 'account/rateLimits/updated':
        return this.rateLimits(params.rateLimits)
      default:
        return []
    }
  }

  /** account/rateLimits/read 응답 등 한도 스냅샷을 이벤트로 */
  rateLimits(raw: unknown): AgentEvent[] {
    const limits = (isObj(raw) ? raw : undefined) as CodexRateLimits | undefined
    const out: AgentEvent[] = []
    const usage = usageFromCodex(limits, Date.now())
    if (usage) out.push({ kind: 'usageInfo', usage })
    const state = codexLimitState(limits)
    if (state.reached) out.push({ kind: 'limitReached', ...(state.resetsAt === undefined ? {} : { resetsAt: state.resetsAt }) })
    return out
  }

  private threadStarted(params: Obj): AgentEvent[] {
    const t = params.thread
    if (!isObj(t) || typeof t.id !== 'string') return []
    const parent = typeof t.parentThreadId === 'string' ? t.parentThreadId : undefined
    if (!parent) return []
    if (this.children.has(t.id)) return []
    this.children.add(t.id)
    return [
      {
        kind: 'subagent',
        phase: 'started',
        id: t.id,
        description: str(t.agentNickname) || str(t.preview),
        type: str(t.agentRole) || undefined,
        toolUseId: t.id,
        parentId: parent === this.mainThreadId ? undefined : parent
      }
    ]
  }

  private itemStarted(params: Obj): AgentEvent[] {
    const item = params.item
    const sub = this.subOf(params.threadId)
    if (!isObj(item) || sub === null) return []
    const tool = toolOf(item)
    if (!tool || typeof item.id !== 'string') return []
    const ev: AgentEvent = { kind: 'tool', name: tool.name, summary: tool.summary, input: tool.input, id: item.id }
    return [sub ? { ...ev, sub } : ev]
  }

  private itemCompleted(params: Obj): AgentEvent[] {
    const item = params.item
    const sub = this.subOf(params.threadId)
    if (!isObj(item) || sub === null) return []
    const out: AgentEvent[] = []
    if (item.type === 'imageGeneration' && typeof item.id === 'string') return this.imageDone(item, sub)
    if ((item.type === 'agentMessage' || item.type === 'plan') && str(item.text).trim()) {
      out.push(sub ? { kind: 'text', text: str(item.text), sub } : { kind: 'text', text: str(item.text) })
    } else if (toolOf(item) && typeof item.id === 'string') {
      out.push({ kind: 'toolResult', id: item.id, ok: item.status !== 'failed' && item.status !== 'declined' })
    }
    if (item.type === 'collabAgentToolCall') out.push(...this.collab(item, sub))
    if (item.type === 'subAgentActivity') out.push(...this.activity(item))
    return out
  }

  /** 이미지 생성 완료: 결과 카드(성공이면 savedPath, 실패면 사유)를 따로 내고 시작 카드를 닫는다 */
  private imageDone(item: Obj, sub: string | undefined): AgentEvent[] {
    const id = str(item.id)
    const failure = imageFailure(item)
    const savedPath = str(item.savedPath)
    const input = { status: str(item.status), savedPath: savedPath || undefined, failure: isObj(item.failure) ? item.failure : undefined, revisedPrompt: str(item.revisedPrompt) || undefined }
    const summary = failure ?? (savedPath ? savedPath.split(/[\\/]/).pop()! : '완료')
    const card: AgentEvent = { kind: 'tool', name: IMAGE_GENERATION, summary, input, id: `${id}#result` }
    return [sub ? { ...card, sub } : card, { kind: 'toolResult', id, ok: !failure }, { kind: 'toolResult', id: `${id}#result`, ok: !failure }]
  }

  /** collab 도구 호출: 새로 띄운 서브에이전트에 지시를 보여 주고, 알려진 상태로 끝난 서브를 닫는다 */
  private collab(item: Obj, sub: string | undefined): AgentEvent[] {
    const out: AgentEvent[] = []
    const receivers = Array.isArray(item.receiverThreadIds) ? item.receiverThreadIds.filter((x): x is string => typeof x === 'string') : []
    if (item.tool === 'spawnAgent' && str(item.prompt)) {
      for (const id of receivers) {
        if (!this.children.has(id)) {
          // thread/started보다 먼저 완료가 와도 서브에이전트가 목록에 생기도록 여기서도 등록한다
          this.children.add(id)
          out.push({ kind: 'subagent', phase: 'started', id, description: '', toolUseId: id, parentId: sub })
        }
        out.push({ kind: 'peer', from: '', text: str(item.prompt), sub: id })
      }
    }
    const states = isObj(item.agentsStates) ? item.agentsStates : {}
    for (const [id, st] of Object.entries(states)) {
      const end = isObj(st) ? AGENT_STATE_END[str(st.status)] : undefined
      if (end && this.children.has(id)) out.push({ kind: 'subagent', phase: 'ended', id, status: end })
    }
    return out
  }

  /** 서브에이전트 활동 항목(started/interacted/interrupted/completed) */
  private activity(item: Obj): AgentEvent[] {
    const id = str(item.agentThreadId)
    if (!id) return []
    const out: AgentEvent[] = []
    if (!this.children.has(id)) {
      this.children.add(id)
      out.push({ kind: 'subagent', phase: 'started', id, description: str(item.agentPath), toolUseId: id })
    }
    if (item.kind === 'completed') out.push({ kind: 'subagent', phase: 'ended', id, status: 'completed' })
    else if (item.kind === 'interrupted') out.push({ kind: 'subagent', phase: 'ended', id, status: 'stopped' })
    return out
  }

  private turnCompleted(params: Obj): AgentEvent[] {
    if (this.subOf(params.threadId) !== undefined) return []
    const turn = params.turn
    if (!isObj(turn)) return []
    const err = isObj(turn.error) ? turn.error : undefined
    const out: AgentEvent[] = []
    if (turn.status === 'failed' && err && isLimitError(err.codexErrorInfo)) out.push({ kind: 'limitReached' })
    const ok = turn.status === 'completed'
    out.push({ kind: 'result', ok, text: err ? str(err.message) : '', sessionId: typeof params.threadId === 'string' ? params.threadId : undefined })
    return out
  }
}
