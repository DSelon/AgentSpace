import fs from 'node:fs'
import { randomUUID } from 'node:crypto'
import { delegatedPermission, effectivePermission, narrowerPermission } from '../../core/delegatePermission'
import { modelMismatch, resolveDelegateModel, type DelegateModel, type ModelLists } from '../../core/delegateModel'
import { isLimited } from '../../core/limits'
import { claudeModelName, codexModelName } from '../../core/modelName'
import { resolveInside } from '../../core/paths'
import { promptSender } from '../../core/promptSender'
import { PROVIDER_LABEL, PROVIDERS } from '../../shared/providers'
import type { Account, Provider } from '../../shared/types'
import type { AccountService } from '../accountService'
import type { ApprovalQueue } from '../approvals'
import type { BridgeCall, BridgeTools, RelayResult, RunArgs } from '../bridge'
import { permissionOf } from '../agents/common'
import type { AgentState, Notify } from '../agents/state'
import type { AgentHost, Located, ProviderAdapter, Session } from '../agents/types'
import { assertRealInside } from '../files/realPath'
import type { QuestionQueue } from '../questions'
import type { AgentRecord, Store } from '../store'
import type { SubagentTracker } from '../subagentTracker'
import type { ToolTracker } from '../toolHooks'
import { Execution, type ExecutionResult } from './execution'
import { RunFiles, runPrompts, RunState } from './host'

/** 도구로 부른 서브가 다시 부를 수 있는 단계 */
const MAX_DEPTH = 3
/** agy는 MCP 도구를 180초에 끊는다. 그 전에 '실행 중'을 돌려주고 wait_subagent로 이어 기다리게 한다 */
export const AGY_CHUNK_MS = 150_000
/** 역할 지침 파일의 최대 크기 */
const MAX_ROLE_BYTES = 200_000
/** 도구 호출 id -> 호출한 서브(Claude)를 기억하는 최대 수 */
const MAX_CALLS = 200

export interface DelegatorDeps {
  store: Store
  state: AgentState
  notify: Notify
  subs: SubagentTracker
  approvals: ApprovalQueue
  questions: QuestionQueue
  files: ToolTracker
  tools: BridgeTools
  mcpUrl(agentId: string): Promise<string>
  forgetMcp(agentId: string): void
  accountsOf(provider: Provider): AccountService | undefined
  /** 메인 에이전트의 세션에 적용되었다고 확인한 권한 모드(세션이 없거나 모르면 undefined) */
  appliedPermission(agentId: string): string | undefined
  /** 이 실행만 쓰는 어댑터를 만든다(모델 목록은 메인 어댑터 것을 복사) */
  createAdapter(provider: Provider, host: AgentHost): ProviderAdapter
  models(): ModelLists
  onImage(file: string): void
}

/** 세션 하나(이어 쓰기 단위). 앱을 끄면 사라진다 */
interface Run {
  record: AgentRecord
  provider: Provider
  project: string
  /** 부른 메인 에이전트 id */
  owner: string
  /** 부른 쪽 id(메인 에이전트, 또는 다른 실행) */
  caller: string
  /** 부른 쪽 표시 이름(지시 말풍선·보고 카드의 상대) */
  callerName: string
  /** (Claude) 호출 시점에 CLI가 알려 준 권한 모드. 이보다 넓게 주지 않는다 */
  callMode?: string
  /** 시작하는 중에 중단을 요청받음 */
  cancelled?: boolean
  depth: number
  model: DelegateModel
  /** 지금 실행 중이면 존재 */
  active?: Promise<ExecutionResult>
  execution?: Execution
  session?: { adapter: ProviderAdapter; loc: Located; session: Session }
  /** 마지막 실행의 결과 글 */
  outcome?: { status: ExecutionResult['status']; text: string }
}

interface Caller {
  id: string
  project: string
  main: AgentRecord
  provider: Provider
  permission: string
  depth: number
}

interface Prepared {
  /** 이어 쓰는 세션 */
  previous?: Run
  model: DelegateModel
  depth: number
}

const STATUS_LABEL = { completed: '완료', failed: '실패', stopped: '중단', running: '실행 중' }
const fail = (text: string): RelayResult => ({ ok: false, text })

/** 역할 지침 파일(프로젝트 안)을 읽는다. 읽을 수 없으면 사유, 프로젝트 밖이면 던진다 */
async function readRole(project: string, rel: string): Promise<{ text: string } | { error: string }> {
  const file = resolveInside(project, rel)
  await assertRealInside(project, file)
  const stat = await fs.promises.stat(file).catch(() => undefined)
  if (!stat?.isFile()) return { error: `역할 지침 파일이 없습니다: ${rel}` }
  if (stat.size > MAX_ROLE_BYTES) return { error: `역할 지침 파일이 너무 큽니다: ${rel}` }
  return { text: (await fs.promises.readFile(file, 'utf-8')).trim() }
}

/** run_subagent·wait_subagent: 다른 AI를 서브에이전트로 실행하고 결과를 돌려준다 */
export class Delegator {
  private runs = new Map<string, Run>()
  /** (Claude) run_subagent 도구 호출 id -> 호출한 서브와 그때의 권한 모드 */
  private calls = new Map<string, { subId?: string; mode?: string }>()

  constructor(private d: DelegatorDeps) {}

  /** 실행 id면 부른 메인 에이전트 id, 아니면 그대로 */
  ownerOf(agentId: string): string {
    return this.runs.get(agentId)?.owner ?? agentId
  }

  noteCall(toolUseId: string, subId: string | undefined, mode?: string): void {
    this.calls.set(toolUseId, { subId, mode })
    if (this.calls.size > MAX_CALLS) this.calls.delete(this.calls.keys().next().value!)
  }

  private callerOf(id: string): Caller | undefined {
    const run = this.runs.get(id)
    const found = this.d.store.findAgent(run?.owner ?? id)
    if (!found) return undefined
    const record = run?.record ?? found.agent
    const provider = this.d.state.providerOf(record)
    const applied = run ? run.session?.adapter.appliedPermission(run.session.session) : this.d.appliedPermission(id)
    return { id, project: found.project, main: found.agent, provider, permission: effectivePermission(provider, permissionOf(record), applied), depth: run?.depth ?? 0 }
  }

  /** 이 호출을 한 서브(없으면 메인 에이전트가 직접) */
  private parentSub(caller: Caller, call: BridgeCall): string | undefined {
    const noted = call.toolUseId ? this.calls.get(call.toolUseId)?.subId : undefined
    if (noted) return noted
    if (call.conversation && this.d.subs.list(caller.id).some((s) => s.id === call.conversation)) return call.conversation
    return this.runs.has(caller.id) ? caller.id : undefined
  }

  async run(callerId: string, args: RunArgs, call: BridgeCall): Promise<RelayResult> {
    const since = Date.now()
    const caller = this.callerOf(callerId)
    if (!caller) return fail('호출한 에이전트를 찾을 수 없습니다.')
    let prepared: Prepared
    try {
      prepared = this.prepare(caller, args)
    } catch (e) {
      return fail((e as Error).message)
    }
    const { previous, model, depth } = prepared
    const id = previous?.record.id ?? `run-${randomUUID().slice(0, 8)}`
    const provider = args.ai
    const run: Run = previous ?? { record: { id, name: '', provider, items: [] }, provider, project: caller.project, owner: caller.main.id, caller: caller.id, callerName: '', depth, model }
    const before = { caller: run.caller, callerName: run.callerName, depth: run.depth, model: run.model, callMode: run.callMode }
    const callMode = call.toolUseId ? this.calls.get(call.toolUseId)?.mode : undefined
    const parentId = this.parentSub(caller, call)
    const callerName = promptSender(this.d.subs.list(run.owner).find((s) => s.id === parentId), caller.main.name)
    // 여기서부터 실행 중: 같은 세션을 동시에 두 번 잇지 못하고, 호출자의 중단이 닿는다
    let settle!: (r: ExecutionResult) => void
    Object.assign(run, { caller: caller.id, callerName, depth, model, callMode, cancelled: false, active: new Promise<ExecutionResult>((r) => (settle = r)) })
    this.runs.set(id, run)
    const release = (error: string): RelayResult => {
      run.active = undefined
      settle({ status: 'failed' })
      if (previous) Object.assign(run, before)
      else this.runs.delete(id)
      return fail(error)
    }
    try {
      const error = await this.launch(run, caller, args, parentId, settle)
      if (error !== undefined) return release(error)
    } catch (e) {
      return release((e as Error).message)
    }
    return args.background ? this.result(run) : this.await(run, caller.provider, call.signal, since)
  }

  async wait(callerId: string, sessionId: string, call: BridgeCall): Promise<RelayResult> {
    const since = Date.now()
    const caller = this.callerOf(callerId)
    const run = this.runs.get(sessionId)
    if (!caller || !run || run.owner !== caller.main.id) return fail(`세션 '${sessionId}'을 찾을 수 없습니다.`)
    return this.await(run, caller.provider, call.signal, since)
  }

  /** 그 AI를 지금 쓸 수 있는 활성 계정. 없거나 로그인·한도 문제면 던진다 */
  private accountFor(provider: Provider): Account {
    const account = this.d.accountsOf(provider)?.active()
    if (!account) throw new Error(`${PROVIDER_LABEL[provider]} 계정이 없습니다.`)
    if (!account.loggedIn) throw new Error(`${PROVIDER_LABEL[provider]} 계정이 로그인되어 있지 않습니다.`)
    if (isLimited(account, Date.now())) throw new Error(`${PROVIDER_LABEL[provider]} 계정이 사용량 한도 상태입니다(초기화 예정 ${new Date(account.limitedUntil!).toLocaleString()}). 다른 계정·모델로 바꾸지 않습니다.`)
    return account
  }

  /** 프로세스를 띄우기 전의 확인 */
  private prepare(caller: Caller, args: RunArgs): Prepared {
    const provider = args.ai
    if (!PROVIDERS.includes(provider)) throw new Error(`ai는 ${PROVIDERS.join(', ')} 중 하나여야 합니다.`)
    if (!args.prompt?.trim()) throw new Error('prompt가 비어 있습니다.')
    let previous: Run | undefined
    if (args.session) {
      previous = this.runs.get(args.session)
      if (!previous || previous.owner !== caller.main.id) throw new Error(`세션 '${args.session}'을 찾을 수 없습니다. session 없이 새로 시작하세요.`)
      if (previous.provider !== provider) throw new Error(`세션 '${args.session}'은 ${PROVIDER_LABEL[previous.provider]}의 것입니다.`)
      if (previous.active) throw new Error(`세션 '${args.session}'은 실행 중입니다. wait_subagent로 결과를 받으세요.`)
    } else if (!args.model?.trim()) throw new Error('새 세션에는 model이 필요합니다.')
    const depth = caller.depth + 1
    if (depth > MAX_DEPTH) throw new Error(`도구로 부른 서브에이전트는 ${MAX_DEPTH}단계까지만 다시 부를 수 있습니다.`)
    this.accountFor(provider)
    let model: DelegateModel
    if (args.model?.trim()) {
      model = resolveDelegateModel(provider, args.model, args.effort, this.d.models())
    } else if (args.effort === undefined) {
      model = previous!.model
    } else {
      model = resolveDelegateModel(provider, previous!.model.version ?? previous!.model.model, args.effort, this.d.models())
    }
    return { previous, model, depth }
  }

  /** 역할 지침을 읽고 세션을 연다. 시작하지 못하면 사유를 돌려준다(서브는 만들지 않는다) */
  private async launch(run: Run, caller: Caller, args: RunArgs, parentId: string | undefined, settle: (r: ExecutionResult) => void): Promise<string | undefined> {
    const { record, provider, model } = run
    let prompt = args.prompt.trim()
    let shown = prompt
    if (args.role_file) {
      const role = await readRole(run.project, args.role_file)
      if ('error' in role) return role.error
      prompt = `${role.text}\n\n${prompt}`
      shown = `${shown}\n\n(역할 지침: ${args.role_file})`
    }
    if (run.cancelled) return '작업을 중단했습니다.'
    // 파일을 읽는 동안 호출자가 권한 모드를 낮췄을 수 있어, 세션을 열기 직전의 값을 쓴다
    const now = this.callerOf(caller.id)
    if (!now) return '호출한 에이전트를 찾을 수 없습니다.'
    const resume = record.sessionId
    const role = args.role?.trim() || record.name || PROVIDER_LABEL[provider]
    // 파일을 읽는 동안 계정이 로그아웃되거나 한도에 도달했을 수 있다
    const account = this.accountFor(provider)
    const before = { name: record.name, modelSetting: record.modelSetting, effortSetting: record.effortSetting, permissionSetting: record.permissionSetting }
    Object.assign(record, { name: role, modelSetting: model.model, effortSetting: model.effort || undefined, permissionSetting: this.permissionFor(now, run) })

    const id = record.id
    const loc: Located = { project: run.project, agent: record }
    const state = new RunState(this.d.store, this.d.notify, this.d.subs, run.owner)
    const abort = new AbortController()
    const files = new RunFiles(this.d.files, { id, owner: caller.main })
    let session: Session | undefined
    const adapter = this.d.createAdapter(provider, this.runHost(run, { state, files, role, signal: abort.signal, sessionOf: () => session }))
    let init: { model?: string; effort?: string } = {}
    const execution = new Execution({
      adapter,
      loc,
      account,
      prompt,
      deps: { state, notify: this.d.notify, subs: this.d.subs, onImage: this.d.onImage },
      verify: (ev) => {
        init = ev
        // Codex·agy 어댑터는 이어 열기에 실패하면 조용히 새 세션을 연다
        if (resume && ev.sessionId !== resume) return '이전 대화를 이어 열 수 없습니다. session 없이 새로 시작하세요.'
        return modelMismatch(provider, model, ev)
      },
      onStart: () => {
        run.outcome = undefined
        this.d.subs.startRun(run.owner, { id, description: args.prompt.trim().slice(0, 80), type: role, provider, status: 'running', parentId, model: init.model ?? model.model, ...(model.effort ? { effort: model.effort } : {}) }, shown, run.callerName)
        state.start()
      },
      onSession: (s) => {
        session = s
        run.session = s && { adapter, loc, session: s }
      }
    })
    run.execution = execution
    const finished = execution.done.then(async (r) => {
      abort.abort()
      files.close()
      this.d.forgetMcp(id)
      // 이 실행이 부른 것은 프로세스가 끝나면 받을 곳이 없다
      this.stopCalledBy(id)
      if (r.limit && r.limit.resetsAt === undefined) r.limit.resetsAt = await adapter.limitResetsAt?.(account.id).catch(() => undefined)
      return r
    })
    if (!(await execution.started)) {
      const r = await finished
      run.execution = undefined
      Object.assign(record, before)
      return this.errorText(provider, r)
    }
    void finished.then((r) => {
      // 삭제·/clear로 잊은 실행은 서브 창·호출자에게 남기지 않는다
      if (this.runs.get(id) === run) this.complete(run, state, r)
      else run.outcome = { status: r.status, text: this.errorText(provider, r) }
      run.active = undefined
      run.execution = undefined
      settle(r)
    })
    return undefined
  }

  /** 실행의 어댑터에 빌려주는 것: 대화·파일 표시는 서브 창으로, 승인·질문은 호출자의 대기열로 */
  private runHost(run: Run, own: { state: RunState; files: RunFiles; role: string; signal: AbortSignal; sessionOf(): Session | undefined }): AgentHost {
    const id = run.record.id
    return {
      state: own.state,
      files: own.files,
      subs: this.d.subs,
      ...runPrompts(this.d.approvals, this.d.questions, { id, owner: run.owner, role: own.role, signal: own.signal, noAlways: run.provider === 'antigravity' }),
      tools: this.d.tools,
      noteRunCall: (toolUseId, subId, mode) => this.noteCall(toolUseId, subId ?? id, mode),
      mcpUrl: (agentId) => this.d.mcpUrl(agentId),
      sessionOf: own.sessionOf,
      permissionChanged: (agentId) => this.permissionChanged(agentId),
      update: () => undefined,
      snapshot: () => this.d.notify.snapshot()
    }
  }

  /** 호출자가 지금 실제로 가진 권한 이하로 */
  private permissionFor(caller: Caller, run: Run): string {
    const mode = run.callMode === undefined ? caller.permission : narrowerPermission(caller.provider, caller.permission, run.callMode)
    return delegatedPermission(caller.provider, mode, run.provider)
  }

  private errorText(provider: Provider, r: ExecutionResult): string {
    const text = r.error ?? '알 수 없는 오류'
    if (!r.limit) return text
    const until = r.limit.resetsAt ? `(초기화 예정 ${new Date(r.limit.resetsAt).toLocaleString()})` : ''
    return `${PROVIDER_LABEL[provider]} ${text}${until} 다른 계정·모델로 바꾸지 않았습니다.`
  }

  /** 실행 결과를 서브 창과 호출자 대화에 반영한다 */
  private complete(run: Run, state: RunState, r: ExecutionResult): void {
    const { record, provider } = run
    const id = record.id
    if (r.status === 'completed') {
      const report = state.answer ? this.d.subs.reportRun(id, provider, run.callerName, state.answer) : undefined
      const main = this.d.store.findAgent(run.owner)
      if (report && main) this.d.state.item(main, 'peer', report.text, { from: report.from, fromProvider: report.fromProvider })
      run.outcome = { status: 'completed', text: state.answer || '(답이 없습니다)' }
    } else {
      const error = this.errorText(provider, r)
      if (!r.shown) this.d.subs.runItem(id, 'system', error)
      run.outcome = { status: r.status, text: state.answer ? `${error}\n\n${state.answer}` : error }
    }
    this.d.subs.endRun(id, r.status)
  }

  /** 끝났으면 결과, 아니면 기다린다. 호출이 끊기거나 agy의 제한 시간이 되면 '실행 중'(실행은 계속) */
  private async await(run: Run, caller: Provider, signal: AbortSignal | undefined, since: number): Promise<RelayResult> {
    if (run.active) {
      let timer: NodeJS.Timeout | undefined
      let onAbort: (() => void) | undefined
      await Promise.race([
        run.active,
        new Promise<void>((resolve) => {
          if (signal?.aborted) return resolve()
          onAbort = resolve
          signal?.addEventListener('abort', onAbort, { once: true })
          if (caller === 'antigravity') timer = setTimeout(resolve, Math.max(0, since + AGY_CHUNK_MS - Date.now()))
        })
      ])
      clearTimeout(timer)
      if (onAbort) signal?.removeEventListener('abort', onAbort)
    }
    return this.result(run)
  }

  private result(run: Run): RelayResult {
    const status = run.active ? 'running' : (run.outcome?.status ?? 'failed')
    const { model, effort } = run.model
    const actual = run.record.model
    const name = run.provider === 'claude' ? claudeModelName(actual) : run.provider === 'codex' ? codexModelName(actual ?? model) : this.d.models().antigravity.find((m) => m.id === model)?.name
    const head = [`상태: ${STATUS_LABEL[status]}`, `세션: ${run.record.id}`, `AI: ${PROVIDER_LABEL[run.provider]} · 모델: ${name ?? actual ?? model}${effort ? ` · 강도: ${effort}` : ''}`].join('\n')
    if (status === 'running') return { ok: true, text: `${head}\n\n아직 실행 중입니다. wait_subagent(session: "${run.record.id}")으로 이어서 기다리세요. 결과를 받기 전에 턴을 끝내지 마세요.` }
    return { ok: status === 'completed', text: `${head}\n\n${run.outcome?.text ?? '결과가 없습니다.'}` }
  }

  private stop(run: Run, reason?: string): void {
    run.cancelled = true
    run.execution?.stop(reason)
  }

  private stopCalledBy(callerId: string): void {
    for (const run of this.runs.values()) if (run.caller === callerId && run.record.id !== callerId) this.stop(run)
  }

  /** 에이전트가 중단·삭제·초기화되거나 프로세스가 끝남: 그 에이전트가 부른(그 안에서 다시 부른 것 포함) 실행을 멈춘다 */
  stopFor(agentId: string): void {
    for (const run of this.runs.values()) if (run.owner === agentId) this.stop(run)
  }

  /** 에이전트 삭제·/clear: 이어 쓰던 세션도 잊는다 */
  forget(agentId: string): void {
    this.stopFor(agentId)
    for (const [id, run] of this.runs) if (run.owner === agentId) this.runs.delete(id)
  }

  /** 그 AI의 계정이 바뀌거나 제거됨 */
  stopProvider(provider: Provider): void {
    for (const run of this.runs.values()) if (run.provider === provider) this.stop(run)
  }

  /** 앱 종료: 시작 중인 것도 막고, 도는 것은 곧바로 정리한다 */
  shutdown(): void {
    for (const run of this.runs.values()) {
      run.cancelled = true
      run.execution?.kill()
    }
    this.runs.clear()
  }

  /**
   * 호출자의 권한 모드가 바뀜: 실행 중인 서브의 권한도 다시 맞춘다.
   * 좁아지는데 지금 턴에 적용할 수 없는 AI의 실행은 넓은 권한으로 두지 않고 중단한다
   */
  permissionChanged(callerId: string): void {
    const caller = this.callerOf(callerId)
    if (!caller) return
    for (const run of this.runs.values()) {
      if (run.caller !== callerId || !run.active) continue
      const mode = this.permissionFor(caller, run)
      const before = run.record.permissionSetting
      if (mode !== before) {
        run.record.permissionSetting = mode
        const s = run.session
        if (s && before !== undefined && narrowerPermission(run.provider, before, mode) === mode) {
          void s.adapter.narrowPermission(s.loc, s.session, mode).then((ok) => {
            if (!ok && run.session === s) this.stop(run, `호출자의 권한 모드가 낮아져 중단했습니다. 진행 중인 ${PROVIDER_LABEL[run.provider]} 턴의 권한은 바꿀 수 없습니다. 이어 하려면 session을 주어 다시 호출하세요.`)
          })
        } else if (s) s.adapter.applySettings(s.loc, s.session, { permission: mode })
      }
      this.permissionChanged(run.record.id)
    }
  }
}
