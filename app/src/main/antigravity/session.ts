import type { PermissionResult } from '@anthropic-ai/claude-agent-sdk'
import { acpCommands, acpToolOf, AcpNormalizer } from '../../core/acpMessages'
import { buildAcpPrompt } from '../../core/acpInput'
import { splitAgyModel } from '../../core/antigravityModels'
import { isAgyLimitMessage } from '../../core/antigravityUsage'
import { InputStream } from '../../core/inputStream'
import type { AgentEvent } from '../../core/sdkMessages'
import type { Attachment, CommandInfo } from '../../shared/types'
import { BRIDGE_SERVER, BRIDGE_TOOLS } from '../bridge'
import type { CodexRpc } from '../codex/rpc'
import { AgySubagents } from './subagents'

/** 턴 중에 서브에이전트 기록을 다시 읽는 간격 */
const SUB_SCAN_MS = 700

/** 승인을 사용자에게 올리는 쪽(AgentManager의 대기열). 결과는 Claude와 같은 PermissionResult로 받는다 */
export interface AgyPrompter {
  approval(tool: string, input: Record<string, unknown>, opts: { canAlways: boolean }): Promise<PermissionResult>
  /** 파일 쓰기를 사용자에게 묻지 않고 허용할지 */
  allowWrite?(paths: string[]): Promise<boolean>
}

export interface AgySessionOptions {
  cwd: string
  /** 이전 ACP 세션 id. 있으면 session/resume(없으면 load), 실패하면 새로 시작 */
  resumeSessionId?: string
  /** 모델 id(추론 강도를 뺀 것, 없으면 서버 기본값) */
  model?: string
  /** 추론 강도(모델이 지원하지 않거나 없으면 서버 값) */
  effort?: string
  /** ANTIGRAVITY_PERMISSION_MODES의 id */
  permission?: string
  /** 에이전트 간 메시지 도구(MCP 서버)의 주소를 얻는다. 없으면 도구를 등록하지 않는다 */
  mcpUrl?: () => Promise<string>
  /** 적용된 권한 모드가 바뀜 */
  onMode?(): void
  /** agy가 대화 기록을 두는 폴더(<계정 폴더>/.gemini/antigravity-cli/brain). 서브에이전트 이름·응답·종료를 여기서 읽는다 */
  brainDir?: string
}

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null
const str = (v: unknown): string => (typeof v === 'string' ? v : '')

/** 앱의 권한 모드 id -> agy가 알려 줄 수 있는 모드 id 후보 */
const MODE_ALIASES: Record<string, string[]> = {
  default: ['default', 'ask', 'manual'],
  'accept-edits': ['accept-edits', 'acceptEdits', 'accept_edits'],
  auto: ['auto'],
  plan: ['plan']
}

const AUTH_ERROR = /authentication required|auth_required|not signed in|not logged in/i
const AUTH_MESSAGE = '로그인이 필요합니다. 계정 창에서 계정을 새로 추가한 뒤 전환하세요. 기존 계정은 전환 전에 제거하지 마세요.'

/**
 * 에이전트 간 메시지 도구(앱 소유)의 호출인지. 실제 agy의 두 형태만 인정한다: 바로 부르는 `mcp_agentspace_send_to_agent`(kind other)와
 * 늦게 불러오는 `call_mcp_tool`(kind execute, rawInput의 ServerName·ToolName). 제목은 보지 않는다(명령 문자열에 도구 이름이 있을 수 있다).
 */
function isBridgeCall(toolCall: Obj): boolean {
  const tools: readonly string[] = BRIDGE_TOOLS
  const name = str(toolCall.name)
  if (name === 'call_mcp_tool') {
    const raw = isObj(toolCall.rawInput) ? toolCall.rawInput : {}
    return str(raw.ServerName) === BRIDGE_SERVER && tools.includes(str(raw.ToolName))
  }
  return tools.some((t) => name === `mcp_${BRIDGE_SERVER}_${t}`)
}

/** rawInput.Path에 쓰는 agy의 파일 도구 */
const WRITE_TOOLS = ['write_file', 'edit_file']

/** session의 configOptions에서 읽은 현재 모델·추론 강도 */
interface ModelConfig {
  model?: string
  effort?: string
  /** 지금 모델이 지원하는 강도 */
  efforts: string[]
}

/** configOptions가 없는 서버면 undefined */
function readConfig(options: unknown): ModelConfig | undefined {
  if (!Array.isArray(options)) return undefined
  const byId = (id: string): Obj | undefined => options.filter(isObj).find((o) => o.id === id)
  const model = byId('model')
  if (!model) return undefined
  const level = byId('thought_level')
  const efforts = level && Array.isArray(level.options) ? level.options.filter(isObj).map((o) => str(o.value)) : []
  return { model: str(model.currentValue) || undefined, effort: level ? str(level.currentValue) || undefined : undefined, efforts }
}

/**
 * Antigravity(`agy acp`, Agent Client Protocol) 연결 하나(에이전트 1개당 1개). Codex의 CodexQuery처럼 비동기로 이벤트를 내보내고(for await),
 * 턴 시작·중단·종료와 서버가 보내는 승인 요청(session/request_permission)을 처리한다.
 */
export class AntigravityQuery implements AsyncIterable<AgentEvent> {
  readonly normalizer = new AcpNormalizer()
  private events = new InputStream<AgentEvent>()
  private sessionId: string | undefined
  /** 적용하려는 값 */
  private model: string | undefined
  private effort: string | undefined
  /** agy가 알려 준 현재 값. configOptions가 없는 서버면 config는 undefined이고 currentId(강도가 붙은 id)만 안다 */
  private config: ModelConfig | undefined
  private currentId: string | undefined
  /** 적용 요청을 차례로 처리하는 줄과 남은 개수(적용 중의 중간 상태는 알리지 않는다) */
  private applying: Promise<void> = Promise.resolve()
  private pendingApplies = 0
  private permission: string | undefined
  private ready: Promise<void> | undefined
  /** session/load의 기록 재생 중: 그동안 오는 갱신은 과거 대화라 버린다 */
  private loading = false
  private promptSent = false
  private interruptPending = false
  private closing = false
  private commands: CommandInfo[] = []
  private availableModes: string[] | undefined
  private startMode: string | undefined
  /** agy가 지금 쓰는 모드 id(세션을 열 때 알려 준 값, 바꾸기에 성공한 값) */
  private modeId: string | undefined
  private subagents: AgySubagents
  private subScan: ReturnType<typeof setInterval> | undefined

  constructor(
    private rpc: CodexRpc,
    private opts: AgySessionOptions,
    private prompter: AgyPrompter
  ) {
    this.model = opts.model || undefined
    this.effort = opts.effort || undefined
    this.permission = opts.permission
    this.subagents = new AgySubagents(opts.brainDir, (ev) => this.events.push(ev))
    rpc.onNotification((method, params) => this.onNotification(method, params))
    rpc.onRequest((method, params) => this.onServerRequest(method, params))
    rpc.onClose(() => this.events.end())
  }

  [Symbol.asyncIterator](): AsyncIterator<AgentEvent> {
    return this.events[Symbol.asyncIterator]()
  }

  get pid(): number | undefined {
    return this.rpc.pid
  }

  /** agy가 알려 준 슬래시 명령(스킬 등) */
  listCommands(): CommandInfo[] {
    return this.commands
  }

  /** initialize 후 세션을 열고(이전 세션이 있으면 이어서) init 이벤트를 낸다. 실패하면 예외 */
  start(version: string): Promise<void> {
    this.ready = this.open(version)
    return this.ready
  }

  private async open(version: string): Promise<void> {
    const init = await this.rpc.request<{ agentCapabilities?: Obj }>('initialize', {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      clientInfo: { name: 'agentspace', title: 'AgentSpace', version }
    })
    const caps = init?.agentCapabilities ?? {}
    const sessionCaps = isObj(caps.sessionCapabilities) ? caps.sessionCapabilities : {}
    const url = await this.opts.mcpUrl?.().catch(() => undefined) // 도구를 못 열어도 대화는 계속한다
    const base = { cwd: this.opts.cwd, mcpServers: url ? [{ type: 'http', name: BRIDGE_SERVER, url, headers: [] }] : [] }
    let res: Obj | undefined
    let id: string | undefined
    const resume = this.opts.resumeSessionId
    if (resume) {
      try {
        if (sessionCaps.resume) {
          res = (await this.rpc.request<Obj | null>('session/resume', { sessionId: resume, ...base })) ?? {}
        } else if (caps.loadSession === true) {
          this.loading = true
          try {
            res = (await this.rpc.request<Obj | null>('session/load', { sessionId: resume, ...base })) ?? {}
          } finally {
            this.loading = false
          }
        }
        if (res) id = resume
      } catch {
        res = undefined // 기록이 없으면 새 세션으로 시작한다
      }
    }
    if (!res) {
      try {
        res = await this.rpc.request<Obj>('session/new', base)
      } catch (e) {
        throw new Error(AUTH_ERROR.test((e as Error).message) ? AUTH_MESSAGE : (e as Error).message) // 로그아웃된 계정: 실제 agy는 Authentication required로 답한다
      }
      id = str(res.sessionId)
    }
    if (!id) throw new Error('Antigravity 세션을 시작하지 못했습니다.')
    this.sessionId = id
    this.subagents.begin(id)
    const modes = isObj(res.modes) ? res.modes : undefined
    this.availableModes = modes && Array.isArray(modes.availableModes) ? modes.availableModes.filter(isObj).map((m) => str(m.id)).filter(Boolean) : undefined
    this.startMode = modes ? str(modes.currentModeId) || undefined : undefined
    const models = isObj(res.models) ? res.models : undefined
    this.currentId = (models ? str(models.currentModelId) : '') || undefined
    this.config = readConfig(res.configOptions)
    this.modeId = this.startMode
    await this.applyMode(this.permission, true)
    await this.applyModel()
    this.events.push({ kind: 'init', sessionId: id, ...this.currentModel() })
  }

  /** agy에 지금 적용되어 있는 모델·강도 */
  private currentModel(): { model?: string; effort?: string } {
    if (this.config) return { model: this.config.model, effort: this.config.effort }
    return this.currentId ? splitAgyModel(this.currentId) : {}
  }

  /** 앱 권한 모드를 agy 모드 id로. 기본(default)은 세션을 열었을 때의 모드로 되돌린다. 모르는 모드면 undefined */
  private modeIdFor(permission: string): string | undefined {
    if (permission === 'default' && this.startMode) return this.startMode
    const candidates = MODE_ALIASES[permission] ?? [permission]
    if (!this.availableModes) return permission === 'default' ? undefined : candidates[0]
    return candidates.find((c) => this.availableModes!.includes(c))
  }

  private async applyMode(permission: string | undefined, atStart = false): Promise<void> {
    if (!permission || !this.sessionId) return
    const modeId = this.modeIdFor(permission)
    if (!modeId || (atStart && modeId === this.startMode)) return // 세션을 열 때 이미 그 모드면 보내지 않는다
    await this.rpc.request('session/set_mode', { sessionId: this.sessionId, modeId }).then(() => this.modeChanged(modeId), () => undefined)
  }

  private modeChanged(modeId: string): void {
    if (modeId === this.modeId) return
    this.modeId = modeId
    this.opts.onMode?.()
  }

  /** 프롬프트를 보낸 적이 있다(턴이 시작됐다) */
  turnStarted = false

  /** 지금 적용된 모드를 앱의 모드 id로. agy가 모드를 알려 주지 않았거나 모르는 값이면 undefined */
  get appliedPermission(): string | undefined {
    const id = this.modeId
    return id === undefined ? undefined : Object.keys(MODE_ALIASES).find((k) => MODE_ALIASES[k].includes(id))
  }

  /** 모델을 먼저, 추론 강도를 나중에 적용한다(모델을 바꾸면 agy가 강도를 바꾼다). 실패하면 agy가 알려 준 값이 그대로 남는다 */
  private async applyModel(): Promise<void> {
    if (!this.sessionId || !this.model) return
    if (!this.config) {
      const id = this.effort ? `${this.model}-${this.effort}` : this.model
      if (id === this.currentId) return
      await this.rpc.request('session/set_model', { sessionId: this.sessionId, modelId: id }).then(() => (this.currentId = id), () => undefined)
      return
    }
    const set = async (configId: string, value: string): Promise<void> => {
      const r = await this.rpc.request<Obj | null>('session/set_config_option', { sessionId: this.sessionId, configId, value }).catch(() => undefined)
      this.config = readConfig(r?.configOptions) ?? this.config
    }
    if (this.model !== this.config.model) await set('model', this.model)
    if (this.effort && this.model === this.config.model && this.effort !== this.config.effort && this.config.efforts.includes(this.effort)) await set('thought_level', this.effort)
  }

  /** 사용자 메시지를 새 턴으로 보낸다. 결과는 이벤트로 온다 */
  startTurn(text: string, attachments: Attachment[]): void {
    if (!this.ready) throw new Error('Antigravity가 아직 시작되지 않았습니다.')
    this.interruptPending = false
    this.promptSent = false
    this.turnStarted = true
    this.stopSubScan()
    this.subScan = setInterval(() => this.subagents.scan(), SUB_SCAN_MS)
    this.subScan.unref?.()
    void this.ready
      .then(() => {
        this.promptSent = true
        const sent = this.rpc.request<{ stopReason?: string } | null>('session/prompt', { sessionId: this.sessionId, prompt: buildAcpPrompt(text, attachments) }, 0)
        if (this.interruptPending) void this.interrupt()
        return sent
      })
      .then((r) => this.finishTurn(r?.stopReason))
      .catch((e: Error) => this.failTurn(e.message))
  }

  private stopSubScan(): void {
    clearInterval(this.subScan)
    this.subScan = undefined
  }

  private finishTurn(stopReason: string | undefined): void {
    if (this.closing) return
    this.stopSubScan()
    this.subagents.finish(stopReason === 'cancelled' || stopReason === 'refusal' ? 'stopped' : 'completed')
    for (const ev of this.normalizer.endTurn()) this.events.push(ev)
    this.events.push({ kind: 'result', ok: stopReason !== 'refusal' && stopReason !== 'cancelled', text: stopReason === 'refusal' ? 'Antigravity가 요청을 거절했습니다.' : '', sessionId: this.sessionId })
  }

  /** 턴을 시작하지 못했거나 도중에 실패했다: 한도 오류면 한도 도달로 알리고, 실패 결과로 끝내 상태가 멈추지 않게 한다 */
  private failTurn(message: string): void {
    if (this.closing) return
    this.stopSubScan()
    this.subagents.finish('stopped')
    for (const ev of this.normalizer.endTurn()) this.events.push(ev)
    if (isAgyLimitMessage(message)) this.events.push({ kind: 'limitReached' })
    this.events.push({ kind: 'result', ok: false, text: AUTH_ERROR.test(message) ? AUTH_MESSAGE : message, sessionId: this.sessionId })
  }

  async interrupt(): Promise<void> {
    if (!this.sessionId || !this.promptSent) {
      this.interruptPending = true // 프롬프트를 보낸 뒤 바로 취소한다
      return
    }
    this.rpc.notify('session/cancel', { sessionId: this.sessionId })
  }

  /** 모델·추론 강도를 바꾼다. 연결되어 있으면 바로 agy에 알리고(진행 중인 턴은 다음 응답부터), 적용된 값을 modelConfig 이벤트로 낸다 */
  setModel(model?: string, effort?: string): Promise<void> {
    this.model = model || undefined
    this.effort = effort || undefined
    if (!this.model || !this.ready) return Promise.resolve()
    this.pendingApplies++
    this.applying = this.applying
      .then(() => this.ready)
      .then(() => this.applyModel())
      .catch(() => undefined)
      .then(() => {
        if (--this.pendingApplies === 0) this.emitModel()
      })
    return this.applying
  }

  /** 요청한 변경을 다 보낸 뒤 agy에 적용되어 있는 모델·강도 */
  applied(): Promise<{ model?: string; effort?: string }> {
    return this.applying.then(() => this.ready).catch(() => undefined).then(() => this.currentModel())
  }

  private emitModel(): void {
    const { model, effort } = this.currentModel()
    if (model && !this.closing) this.events.push({ kind: 'modelConfig', model, effort })
  }

  async setPermissionMode(mode: string): Promise<void> {
    this.permission = mode
    if (this.ready) await this.ready.then(() => this.applyMode(mode)).catch(() => undefined)
  }

  /** 컨텍스트 사용률은 usage_update 알림으로 이미 이벤트로 낸다 */
  async getContextUsage(): Promise<{ percentage?: number }> {
    return {}
  }

  close(): void {
    this.closing = true
    this.stopSubScan()
    this.events.end()
    this.rpc.close()
  }

  private onNotification(method: string, params: unknown): void {
    if (this.closing || method !== 'session/update' || !isObj(params) || this.loading) return
    if (this.sessionId && typeof params.sessionId === 'string' && params.sessionId !== this.sessionId) return
    const update = params.update
    if (isObj(update) && update.sessionUpdate === 'current_mode_update' && str(update.currentModeId)) this.modeChanged(str(update.currentModeId))
    if (isObj(update) && update.sessionUpdate === 'available_commands_update') {
      this.commands = acpCommands(update.availableCommands)
      return
    }
    if (isObj(update) && update.sessionUpdate === 'config_option_update') {
      this.config = readConfig(update.configOptions) ?? this.config
      // 세션을 여는 중이거나 적용 중의 중간 상태는 알리지 않는다(끝난 뒤의 값을 init·modelConfig로 낸다)
      if (this.sessionId && this.promptSent && this.pendingApplies === 0) this.emitModel()
      return
    }
    for (const ev of this.normalizer.handle(update)) {
      if (ev.kind === 'tool' && ev.sub) {
        this.subagents.sawTool(ev.sub)
        const call = isObj(update) ? update : {}
        if (this.subagents.acpTool(ev.sub, str(call.name), call.rawInput)) {
          this.events.push({ ...ev, silent: true })
          continue
        }
      }
      this.events.push(ev)
    }
  }

  /** 서버가 보낸 요청: 승인은 사용자에게 올리고, 그 밖은 지원하지 않는다고 답한다 */
  private async onServerRequest(method: string, params: unknown): Promise<unknown> {
    if (method !== 'session/request_permission') throw new Error(`지원하지 않는 요청입니다: ${method}`)
    const p = isObj(params) ? params : {}
    const call = isObj(p.toolCall) ? p.toolCall : {}
    const options = (Array.isArray(p.options) ? p.options : []).filter(isObj)
    const pick = (...kinds: string[]): string | undefined => {
      for (const k of kinds) {
        const o = options.find((x) => x.kind === k)
        if (o && typeof o.optionId === 'string') return o.optionId
      }
      return undefined
    }
    const selected = (id: string | undefined): Obj => ({ outcome: id ? { outcome: 'selected', optionId: id } : { outcome: 'cancelled' } })
    if (isBridgeCall(call)) return selected(pick('allow_once', 'allow_always')) // 앱이 연 에이전트 간 메시지 도구는 묻지 않는다
    const target = isObj(call.rawInput) ? str(call.rawInput.Path) : ''
    if (call.kind === 'edit' && WRITE_TOOLS.includes(str(call.name)) && target && this.prompter.allowWrite) {
      const locations = (Array.isArray(call.locations) ? call.locations : []).filter(isObj).map((l) => str(l.path)).filter(Boolean)
      if (await this.prompter.allowWrite([target, ...locations])) return selected(pick('allow_once'))
    }
    const tool = acpToolOf(call)
    const r = await this.prompter.approval(tool.name, tool.input, { canAlways: !!pick('allow_always') })
    if (r.behavior === 'deny') return selected(pick('reject_once', 'reject_always'))
    return selected(r.updatedPermissions ? pick('allow_always', 'allow_once') : pick('allow_once', 'allow_always'))
  }
}
