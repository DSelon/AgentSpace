import type { AgentEvent } from './sdkMessages'
import { codexLimitState, usageFromCodex, type CodexRateLimits } from './codexUsage'
import { compactInput } from './toolDetail'
import { callsAgentCli } from './agentCli'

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
export function toolOf(item: Obj): { name: string; summary: string; input: unknown } | undefined {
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
    case 'sleep':
      return { name: 'Sleep', summary: `${Number(item.durationMs ?? 0) / 1000}초`, input: { durationMs: item.durationMs } }
    case 'collabAgentToolCall':
      return { name: str(item.tool) || 'collab', summary: str(item.prompt).slice(0, 160), input: compactInput({ prompt: item.prompt, model: item.model }) }
    default:
      return undefined
  }
}

/**
 * Thread 정보의 서브에이전트 이름: 종류는 역할(기본 역할 default는 서로 구분되지 않으므로 뺀다), 설명은 별명.
 * 화면 이름은 Claude와 같이 종류 우선, 없으면 설명이다.
 */
export function codexSubName(thread: unknown): { description: string; type?: string } {
  const t = isObj(thread) ? thread : {}
  const role = str(t.agentRole)
  return { description: str(t.agentNickname), ...(role && role !== 'default' ? { type: role } : {}) }
}

/**
 * Codex app-server 알림을 앱 이벤트로 바꾼다. 서브에이전트(다른 thread)의 이벤트는 sub에 thread id를 붙인다.
 * thread id가 서브에이전트의 id이자 귀속 키다(SubagentTracker의 toolUseId 자리).
 */
export class CodexNormalizer {
  /** 메인 thread id. thread/start·resume 응답으로 정해진다 */
  mainThreadId: string | undefined
  private children = new Set<string>()
  /** 에이전트 경로(/root/a) -> 서브 thread id */
  private paths = new Map<string, string>()

  threadOfPath(agentPath: string): string | undefined {
    return this.paths.get(agentPath)
  }
  /** 서브 thread의 모델·추론 강도. 아직 목록에 없는 thread의 값도 담아 두었다가 등록할 때 낸다 */
  private settings = new Map<string, { model: string; effort: string }>()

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
      case 'turn/started': {
        // 끝난 서브가 메시지를 받아 다시 일한다
        const id = str(params.threadId)
        return this.children.has(id) ? [{ kind: 'subagent', phase: 'started', id, toolUseId: id, description: '' }] : []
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
      case 'thread/settings/updated': {
        const s = params.threadSettings
        return isObj(s) ? this.subSetting(params.threadId, s.model, s.effort) : []
      }
      case 'model/rerouted':
        return this.subSetting(params.threadId, params.toModel, undefined)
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

  /**
   * 서브 thread의 모델·강도를 기록하고, 바뀌었거나 방금 등록한 서브(added)면 subModel 이벤트를 낸다. 빈 값은 아는 값을 지우지 않는다.
   * spawnAgent 항목의 값(fromSpawn)은 가장 낮은 순위라 이미 아는 값을 바꾸지 않는다.
   */
  private subSetting(id: unknown, model: unknown, effort: unknown, { added = false, fromSpawn = false } = {}): AgentEvent[] {
    if (typeof id !== 'string' || id === this.mainThreadId) return []
    const old = this.settings.get(id) ?? { model: '', effort: '' }
    const merge = (known: string, next: unknown): string => (fromSpawn ? known || str(next) : str(next) || known)
    const cur = { model: merge(old.model, model), effort: merge(old.effort, effort) }
    this.settings.set(id, cur)
    const changed = cur.model !== old.model || cur.effort !== old.effort
    if (!this.children.has(id) || (!changed && !added) || (!cur.model && !cur.effort)) return []
    return [{ kind: 'subModel', sub: id, model: cur.model, ...(cur.effort ? { effort: cur.effort } : {}) }]
  }

  private threadStarted(params: Obj): AgentEvent[] {
    const t = params.thread
    if (!isObj(t) || typeof t.id !== 'string') return []
    const parent = typeof t.parentThreadId === 'string' ? t.parentThreadId : undefined
    if (!parent) return []
    const name = codexSubName(t)
    if (this.children.has(t.id)) return [{ kind: 'subName', sub: t.id, ...name }, ...this.subSetting(t.id, t.model, t.reasoningEffort)]
    this.children.add(t.id)
    return [
      {
        kind: 'subagent',
        phase: 'started',
        id: t.id,
        description: name.description || str(t.preview),
        type: name.type,
        toolUseId: t.id,
        parentId: parent === this.mainThreadId ? undefined : parent
      },
      ...this.subSetting(t.id, t.model, t.reasoningEffort, { added: true })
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
      const command = item.type === 'commandExecution' ? str(item.command) : ''
      if (command && str(item.aggregatedOutput) && callsAgentCli(command)) out.push({ kind: 'shellOutput', id: item.id, text: str(item.aggregatedOutput) })
      out.push({ kind: 'toolResult', id: item.id, ok: item.status !== 'failed' && item.status !== 'declined', ...(item.status === 'declined' ? { notRun: true } : {}) })
    }
    if (item.type === 'collabAgentToolCall') out.push(...this.collab(item, sub))
    if (item.type === 'subAgentActivity') out.push(...this.activity(item, sub))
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

  /** 처음 보는 서브 thread를 등록하고 시작 이벤트를 낸다(아는 서브면 빈 목록) */
  private register(id: string, parentId: string | undefined): AgentEvent[] {
    if (this.children.has(id)) return []
    this.children.add(id)
    return [{ kind: 'subagent', phase: 'started', id, description: '', toolUseId: id, parentId }]
  }

  /** collab 도구 호출: 지시·추가 지시를 받는 서브에이전트에 보여 주고, 알려진 상태로 끝난 서브를 닫는다 */
  private collab(item: Obj, sub: string | undefined): AgentEvent[] {
    const out: AgentEvent[] = []
    const receivers = Array.isArray(item.receiverThreadIds) ? item.receiverThreadIds.filter((x): x is string => typeof x === 'string') : []
    if (item.tool === 'spawnAgent') {
      for (const id of receivers) {
        // thread/started보다 먼저 완료가 와도(codex 0.172는 서브의 thread/started를 보내지 않는다) 목록에 생기도록 여기서도 등록한다
        const added = str(item.prompt) ? this.register(id, sub) : []
        out.push(...added)
        // 완료 항목의 값은 물려받은 값까지 반영된 실제 값이다(시작 항목은 요청한 값)
        out.push(...this.subSetting(id, item.model, item.reasoningEffort, { added: added.length > 0, fromSpawn: true }))
        // 서브가 서브를 띄운 지시의 보낸 쪽은 그 상위 서브다
        if (str(item.prompt)) out.push({ kind: 'peer', from: '', text: str(item.prompt), sub: id, ...(sub ? { fromTool: sub } : {}) })
      }
    }
    // multi-agent v1의 추가 지시. 앱을 다시 켠 뒤에는 받는 서브가 목록에 없을 수 있어 여기서도 등록한다
    if (item.tool === 'sendInput' && item.status !== 'failed' && str(item.prompt)) {
      for (const id of receivers.filter((r) => r !== this.mainThreadId)) {
        out.push(...this.register(id, sub))
        out.push({ kind: 'peer', from: '', text: str(item.prompt), sub: id, unique: true, ...(sub ? { fromTool: sub } : {}) })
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
  private activity(item: Obj, sub: string | undefined): AgentEvent[] {
    const id = str(item.agentThreadId)
    // interacted(send_message)의 대상은 메인일 수 있다: 서브가 아니다
    if (!id || id === this.mainThreadId) return []
    const agentPath = str(item.agentPath)
    if (agentPath) this.paths.set(agentPath, id)
    const out: AgentEvent[] = []
    const added = !this.children.has(id)
    if (added) {
      this.children.add(id)
      // 띄운 것(started)이 아니면 보낸 쪽이 상위가 아니다: 경로의 윗마디가 상위다
      const parentId = item.kind === 'started' || !agentPath ? sub : this.paths.get(agentPath.slice(0, agentPath.lastIndexOf('/')))
      // agentPath(/root/a/b)의 마지막 마디가 작업 이름이다
      out.push({ kind: 'subagent', phase: 'started', id, description: agentPath.split('/').pop() ?? '', toolUseId: id, parentId })
    }
    out.push(...this.subSetting(id, item.model, item.reasoningEffort, { added }))
    // exec 안에서 부른 interrupt_agent(항목 id가 exec-)는 기록에 도구 호출이 없다. 직접 호출(call_)의 카드는 rollout에서 나온다
    const callId = str(item.id)
    if (item.kind === 'interrupted' && callId.startsWith('exec-')) {
      const target = agentPath.split('/').pop() ?? ''
      out.push({ kind: 'tool', name: 'interrupt_agent', summary: target, input: { target }, id: callId, passive: true, ...(sub ? { sub } : {}) }, { kind: 'toolResult', id: callId })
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
