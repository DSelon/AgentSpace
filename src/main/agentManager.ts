import { accountLabel } from '../core/accountLabel'
import { randomUUID } from 'node:crypto'
import { query, type EffortLevel, type Options, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import { buildContent } from '../core/attachments'
import { decideOnLimit, decideOnWake } from '../core/limitFlow'
import { nextResetAt } from '../core/resets'
import { planTranscript } from '../core/transcript'
import { isLimited, normalizeResetsAtMs } from '../core/limits'
import { normalizeSdkMessage, type AgentEvent } from '../core/sdkMessages'
import { AVATAR_PRESETS, DEFAULT_EFFORT, DEFAULT_MODEL, EFFORT_LEVELS, MODEL_CHOICES, type Account, type AgentMeta, type Attachment, type AgentPatch, type AgentStatus, type ChatItem, type PushEvent, type SubagentMeta } from '../shared/types'
import type { AccountService } from './accountService'
import type { FileService } from './fileService'
import { AwaitingTracker, buildToolHooks } from './toolHooks'
import { hasSession, transferSession } from './sessionTransfer'
import type { AgentRecord, Store } from './store'

interface Located {
  project: string
  agent: AgentRecord
}

/** 에이전트에 보낼 한 번의 사용자 입력 */
interface Outgoing {
  text: string
  attachments: Attachment[]
}

type RunOutcome = { kind: 'done' } | { kind: 'limit'; resetsAt?: number }

const MAX_SUB_ITEMS = 500
const MAX_TIMER_MS = 2 ** 31 - 1

export class AgentManager {
  private runs = new Map<string, { abort: AbortController; close: () => void }>()
  private timers = new Map<string, NodeJS.Timeout>()
  /** 한도 때문에 시작하지 못한 사용자 메시지. 자동 재개 때 재개 메시지 대신 보낸다. */
  private unsent = new Map<string, Outgoing>()
  /** 작업 중에 연속으로 보낸 사용자 메시지. 현재 실행이 끝나면 차례로 보낸다. */
  private queue = new Map<string, Outgoing[]>()
  private waitAccount = new Map<string, string>()
  /** 에이전트별 서브에이전트(런타임 전용. setStatus가 runtime을 덮어쓰므로 따로 둔다) */
  private subagents = new Map<string, SubagentMeta[]>()
  /** 서브에이전트 대화(런타임 전용, 서브에이전트 id별). 저장하지 않으며 새 실행/삭제 때 부모 목록과 함께 지운다 */
  private subItems = new Map<string, ChatItem[]>()
  /** 서브에이전트를 띄운 도구 호출 id(task_started.tool_use_id) -> 서브에이전트 id. 메시지의 parent_tool_use_id로 귀속한다 */
  private subByTool = new Map<string, string>()
  private resetTimer: NodeJS.Timeout | undefined

  constructor(
    private store: Store,
    private accounts: AccountService,
    private files: FileService,
    private notify: { snapshot(): void; push(e: PushEvent): void }
  ) {}

  // ---------- 조회/관리 ----------

  metas(project: string): AgentMeta[] {
    return this.store.agentsOf(project).map((a) => {
      const rt = this.store.runtime.get(a.id)
      return { id: a.id, name: a.name, subagents: this.subagents.get(a.id) ?? [], status: rt?.status ?? 'idle', waitUntil: rt?.waitUntil, awaiting: rt?.awaiting || undefined, model: a.model, effort: a.effort, avatar: a.avatar, contextPercent: a.contextPercent, contextMax: a.contextMax, modelSetting: a.modelSetting ?? DEFAULT_MODEL, effortSetting: a.effortSetting ?? DEFAULT_EFFORT }
    })
  }

  runningNames(project: string): string[] {
    return this.store.agentsOf(project).filter((a) => this.store.runtime.get(a.id)?.status === 'running').map((a) => a.name)
  }

  items(agentId: string): ChatItem[] {
    return this.subItems.get(agentId) ?? this.store.findAgent(agentId)?.agent.items ?? []
  }

  create(project: string, name: string): string {
    const list = this.store.agentsOf(project)
    const agent: AgentRecord = { id: randomUUID(), name: name.trim() || `에이전트 ${list.length + 1}`, items: [] }
    list.push(agent)
    this.store.save()
    this.notify.snapshot()
    return agent.id
  }

  rename(agentId: string, name: string): void {
    const loc = this.locate(agentId)
    const trimmed = name.trim()
    if (!trimmed) throw new Error('에이전트 이름을 입력하세요.')
    loc.agent.name = trimmed
    this.store.save()
    this.notify.snapshot()
  }

  /** 초상화/모델/추론 강도 변경. 모델·추론 강도는 이미 실행 중인 작업에는 영향이 없고 다음 실행부터 적용된다. */
  update(agentId: string, patch: AgentPatch): void {
    const loc = this.locate(agentId)
    const check = (value: string | null | undefined, allowed: readonly string[], label: string): void => {
      if (typeof value === 'string' && !allowed.includes(value)) throw new Error(`지원하지 않는 ${label}입니다.`)
    }
    check(patch.avatar, AVATAR_PRESETS, '초상화')
    check(patch.model, MODEL_CHOICES, '모델')
    check(patch.effort, EFFORT_LEVELS, '추론 강도')
    const apply = (key: 'avatar' | 'modelSetting' | 'effortSetting', value: string | null | undefined): void => {
      if (value === undefined) return
      if (value === null) delete loc.agent[key]
      else loc.agent[key] = value
    }
    apply('avatar', patch.avatar)
    apply('modelSetting', patch.model)
    apply('effortSetting', patch.effort)
    this.store.save()
    this.notify.snapshot()
  }

  /** 실행 중이어도 즉시 제거한다: 진행 중인 실행을 중단하고 타이머를 해제한 뒤 목록에서 지운다. */
  delete(agentId: string): void {
    const loc = this.locate(agentId)
    this.stop(agentId)
    const list = this.store.agentsOf(loc.project)
    list.splice(list.indexOf(loc.agent), 1)
    this.store.runtime.delete(agentId)
    this.unsent.delete(agentId)
    this.queue.delete(agentId)
    this.clearSubagents(agentId)
    this.store.save()
    this.notify.snapshot()
  }

  /** 앱 종료 시 실행 중인 세션과 타이머를 정리 */
  shutdown(): void {
    clearTimeout(this.resetTimer)
    for (const t of this.timers.values()) clearTimeout(t)
    this.timers.clear()
    for (const r of this.runs.values()) r.close()
  }

  // ---------- 계정 한도 초기화 기록 ----------

  /**
   * limitedUntil이 지난 계정을 해제하고 계정당 한 번만 '한도 초기화'를 모든 프로젝트 로그에 기록한 뒤,
   * 다음 초기화 시각에 다시 실행되도록 타이머를 건다. 앱 시작 시, 한도 도달 직후, 대기 해제 시 호출한다.
   */
  sweepResets(): void {
    const now = Date.now()
    const released = this.accounts.clearExpired(now, (a) => {
      for (const project of this.store.data.projects) {
        this.store.addLog(project, { kind: 'limit_reset', text: `사용량 한도 초기화: ${accountLabel(a)}`, agentName: '시스템' })
      }
    })
    if (released.length > 0) this.notify.snapshot()
    clearTimeout(this.resetTimer)
    const next = nextResetAt(this.accounts.list(), now)
    if (next !== undefined) {
      this.resetTimer = setTimeout(() => this.sweepResets(), Math.min(next - now + 500, MAX_TIMER_MS))
    }
  }

  // ---------- 메시지 전송 / 중단 ----------

  /** 실행을 시작하고 바로 반환한다(진행 상황은 이벤트로 전달). */
  send(agentId: string, text: string, attachments: Attachment[] = []): void {
    const loc = this.locate(agentId)
    const prompt = text.trim()
    if (!prompt && attachments.length === 0) return
    const busy = this.runs.has(agentId)
    const isClear = prompt === '/clear' && attachments.length === 0
    if (busy && isClear) throw new Error('작업 중에는 /clear를 사용할 수 없습니다. 먼저 중단하세요.')
    this.cancelTimer(agentId)
    if (isClear) {
      this.clear(loc)
      return
    }
    const isImage = (a: Attachment): boolean => !!a.thumb
    const files = attachments.filter((a) => !isImage(a)).map((a) => a.name)
    const images = attachments.filter(isImage).map((a) => a.thumb as string)
    this.item(loc, 'user', prompt, undefined, files.length > 0 ? files : undefined, images.length > 0 ? images : undefined)
    const out = { text: prompt, attachments: attachments.map(({ thumb: _t, ...a }) => a) }
    if (busy) {
      const q = this.queue.get(agentId) ?? []
      q.push(out)
      this.queue.set(agentId, q)
      return
    }
    void this.execute(loc, out)
  }

  /** /clear: 화면의 대화 내역을 비우고 SDK 세션도 끊는다(다음 메시지는 새 세션으로 시작). SDK에는 보내지 않는다. */
  private clear(loc: Located): void {
    const { agent } = loc
    this.unsent.delete(agent.id)
    this.queue.delete(agent.id)
    this.waitAccount.delete(agent.id)
    agent.items = []
    delete agent.sessionId
    delete agent.lastAccountId
    delete agent.contextPercent
    this.store.save()
    this.setStatus(agent.id, 'idle')
    this.notify.push({ type: 'cleared', agentId: agent.id })
  }

  stop(agentId: string): void {
    this.cancelTimer(agentId)
    this.unsent.delete(agentId)
    this.queue.delete(agentId)
    const run = this.runs.get(agentId)
    if (run) {
      run.abort.abort()
      run.close()
    } else if (this.store.runtime.get(agentId)?.status !== undefined) {
      this.setStatus(agentId, 'idle')
    }
  }

  // ---------- 실행 루프 ----------

  private async execute(loc: Located, first: Outgoing): Promise<void> {
    let out = first
    let account = this.accounts.active()
    try {
      for (;;) {
        if (!account) {
          this.item(loc, 'system', '등록된 계정이 없습니다. 상단의 계정 메뉴에서 계정을 등록하고 로그인하세요.')
          this.queue.delete(loc.agent.id)
          this.setStatus(loc.agent.id, 'error')
          return
        }
        if (isLimited(account, Date.now())) {
          // 이미 한도인 계정이 활성 상태: 새 도달 기록 없이 후속 처리만
          this.unsent.set(loc.agent.id, out)
          const next = this.afterLimit(loc, account)
          if (!next) return
          this.unsent.delete(loc.agent.id)
          account = next
          continue
        }

        const outcome = await this.runOnce(loc, account, out)
        if (outcome.kind === 'done') break

        const until = this.accounts.markLimited(account.id, outcome.resetsAt, Date.now())
        this.store.addLog(loc.project, {
          kind: 'limit_reached',
          text: `사용량 한도 도달: ${accountLabel(account)} (초기화 예정 ${new Date(until).toLocaleString()})`,
          agentName: loc.agent.name
        })
        this.sweepResets() // 다음 초기화 시각에 맞춰 타이머 설정
        this.notify.snapshot()
        const next = this.afterLimit(loc, account)
        if (!next) return
        account = next
        out = { text: this.store.data.settings.resumeMessage, attachments: [] }
        this.item(loc, 'system', `계정 전환 후 작업을 이어갑니다: ${out.text}`)
      }
      const next = this.queue.get(loc.agent.id)?.shift()
      if (next) {
        void this.execute(loc, next)
        return
      }
      if (this.store.runtime.get(loc.agent.id)?.status === 'running') this.setStatus(loc.agent.id, 'idle')
    } catch (e) {
      this.queue.delete(loc.agent.id)
      this.item(loc, 'system', `오류: ${(e as Error).message}`)
      this.setStatus(loc.agent.id, 'error')
    }
  }

  private async runOnce(loc: Located, account: Account, out: Outgoing): Promise<RunOutcome> {
    const { agent, project } = loc
    const abort = new AbortController()
    this.clearSubagents(agent.id) // 새 실행: 이전 서브에이전트 목록·대화 초기화
    this.setStatus(agent.id, 'running')
    this.prepareSession(loc, account)
    agent.lastAccountId = account.id
    this.store.save()

    let prompt: string | AsyncIterable<SDKUserMessage> = out.text
    let dirs: string[] = []
    if (out.attachments.length > 0) {
      const built = buildContent(out.text, out.attachments)
      dirs = built.dirs
      const message = { type: 'user', message: { role: 'user', content: built.content }, parent_tool_use_id: null } as SDKUserMessage
      prompt = (async function* () {
        yield message
      })()
    }

    const awaiting = new AwaitingTracker((waiting) => this.setAwaiting(agent.id, waiting))
    const options: Options = {
      cwd: project,
      additionalDirectories: dirs.length > 0 ? dirs : undefined,
      title: agent.sessionId ? undefined : agent.name, // 새 세션의 제목 = 에이전트 이름(이후 /rename이 양쪽을 바꾼다)
      env: this.accounts.envFor(account),
      resume: agent.sessionId,
      model: agent.modelSetting ?? DEFAULT_MODEL,
      effort: (agent.effortSetting ?? DEFAULT_EFFORT) as EffortLevel,
      includePartialMessages: true,
      thinking: { type: 'adaptive', display: 'summarized' }, // 생각 내용을 받아 입력란 위에 보여 주기 위해 요약본을 요청한다
      permissionMode: 'acceptEdits', // 설정 UI 없이 고정(파일 편집 자동 승인)
      allowedTools: ['Read', 'Glob', 'Grep'],
      systemPrompt: { type: 'preset', preset: 'claude_code' },
      abortController: abort,
      hooks: buildToolHooks(this.files, project, agent, (level) => this.setEffort(agent, level), (subId, level) => this.setSubEffort(agent.id, subId, level), awaiting)
    }

    const q = query({ prompt, options })
    this.runs.set(agent.id, { abort, close: () => q.close() })

    let limit: { resetsAt?: number } | undefined
    let lastRejectedResetsAt: number | undefined
    try {
      for await (const raw of q) {
        for (const ev of normalizeSdkMessage(raw)) {
          switch (ev.kind) {
            case 'init':
              this.setSession(agent, ev.sessionId)
              this.setModel(agent, ev.model)
              break
            case 'title':
              this.setName(agent, ev.title)
              break
            case 'delta': {
              const target = ev.sub ? this.subByTool.get(ev.sub) : agent.id
              if (target) this.notify.push({ type: 'delta', agentId: target, text: ev.text })
              break
            }
            case 'thinking': {
              const target = ev.sub ? this.subByTool.get(ev.sub) : agent.id
              if (target) this.notify.push({ type: 'thinking', agentId: target, text: ev.text })
              break
            }
            case 'text':
            case 'tool': {
              const kind = ev.kind === 'text' ? 'assistant' : 'tool'
              const text = ev.kind === 'text' ? ev.text : ev.summary
              const tool = ev.kind === 'tool' ? ev.name : undefined
              if (!ev.sub) this.item(loc, kind, text, tool)
              else this.subItem(ev.sub, kind, text, tool)
              break
            }
            case 'toolResult':
              awaiting.remove(ev.id)
              break
            case 'subModel':
              this.setSubagent(agent.id, this.subByTool.get(ev.sub), (s) => (s.model === ev.model ? false : ((s.model = ev.model), true)))
              break
            case 'subagent':
              this.onSubagent(agent.id, ev)
              break
            case 'rateLimit':
              this.accounts.updateUsage(account.id, ev.info, Date.now())
              if (ev.info.status === 'rejected') {
                lastRejectedResetsAt = ev.info.resetsAt === undefined ? undefined : normalizeResetsAtMs(ev.info.resetsAt)
                limit ??= { resetsAt: lastRejectedResetsAt }
              }
              this.notify.snapshot()
              break
            case 'assistantError':
              if (ev.error === 'rate_limit') limit ??= { resetsAt: lastRejectedResetsAt }
              else this.item(loc, 'system', `오류(${ev.error})`)
              break
            case 'usage':
              // 실행 중 근사: 마지막으로 아는 윈도우 크기로 나눈다(모르면 이전 값 유지)
              if (agent.contextMax) this.setContext(agent, Math.min(100, (ev.tokens / agent.contextMax) * 100), agent.contextMax)
              break
            case 'result':
              if (ev.sessionId) this.setSession(agent, ev.sessionId)
              if (!ev.ok && !limit) this.item(loc, 'system', `실행 실패: ${ev.text || '알 수 없는 오류'}`)
              try {
                // 세션이 열려 있는 지금만 조회할 수 있다. 실패하면 근사값을 그대로 둔다.
                const u = await q.getContextUsage({ detail: 'summary' })
                if (typeof u.percentage === 'number') this.setContext(agent, u.percentage, u.maxTokens)
              } catch {
                /* 무시 */
              }
              break
          }
        }
        if (limit) {
          q.close()
          break
        }
      }
    } catch (e) {
      if (!limit && !abort.signal.aborted) throw e
    } finally {
      this.runs.delete(agent.id)
      this.files.clearAgent(agent.id)
      this.stopSubagents(agent.id)
    }

    if (limit) return { kind: 'limit', resetsAt: limit.resetsAt }
    if (abort.signal.aborted) {
      this.item(loc, 'system', '작업을 중단했습니다.')
      this.setStatus(agent.id, 'idle')
    }
    return { kind: 'done' }
  }

  // ---------- 한도 처리 ----------

  /**
   * resume 전에 세션 transcript가 이 계정 폴더에 있도록 준비한다. 수동 전환, 다른 에이전트의 자동 전환 등
   * 어떤 경로로 계정이 바뀌었든 여기서 한 번에 처리한다(마지막 사용 계정을 복사 원본으로 우선).
   */
  private prepareSession(loc: Located, account: Account): void {
    const { agent, project } = loc
    if (!agent.sessionId) return
    const sessionId = agent.sessionId
    const all = this.accounts.list()
    const plan = planTranscript({
      targetId: account.id,
      lastUsedId: agent.lastAccountId,
      accountIds: all.map((a) => a.id),
      has: (id) => {
        const a = this.accounts.get(id)
        return !!a && hasSession(project, sessionId, a.configDir)
      }
    })
    if (plan.type === 'copy') {
      const from = this.accounts.get(plan.fromId)
      if (from && transferSession(project, sessionId, from.configDir, account.configDir)) return
    }
    if (plan.type === 'missing' || plan.type === 'copy') {
      this.item(loc, 'system', '이전 대화 기록을 이 계정으로 옮기지 못해 대화 문맥이 이어지지 않을 수 있습니다.')
    }
  }

  /** 한도 도달 후 결정에 따라 전환하거나 대기한다. 전환했으면 새 계정을, 아니면 undefined를 반환. */
  private afterLimit(loc: Located, account: Account): Account | undefined {
    const settings = this.store.data.settings
    // 다른 에이전트가 이미 가용한 다른 계정으로 전환해 두었으면 그 계정을 따라간다(전환 로그 중복 방지).
    const active = this.accounts.active()
    if (active && active.id !== account.id && !isLimited(active, Date.now())) return active
    const decision = decideOnLimit({ accounts: this.accounts.list(), limitedId: account.id, now: Date.now(), autoSwitch: settings.autoSwitch })
    if (decision.type === 'switch') {
      const to = this.accounts.get(decision.toId)
      if (to) {
        this.switchAccount(loc, account, to)
        return to
      }
    }
    if (decision.type === 'wait') {
      this.waitFor(loc, account.id, decision.until)
    } else {
      this.setStatus(loc.agent.id, 'limited')
      this.item(loc, 'system', '사용량 한도에 도달했지만 초기화 시각을 알 수 없어 자동 대기하지 않습니다.')
    }
    return undefined
  }

  private switchAccount(loc: Located, from: Account, to: Account): void {
    if (this.accounts.active()?.id === to.id) return
    this.accounts.setActive(to.id) // transcript는 다음 runOnce의 prepareSession이 옮긴다
    this.store.addLog(loc.project, { kind: 'account_switch', text: `계정 전환: ${accountLabel(from)} → ${accountLabel(to)}`, agentName: loc.agent.name })
    this.notify.snapshot()
  }

  private waitFor(loc: Located, accountId: string, until: number): void {
    const id = loc.agent.id
    this.cancelTimer(id)
    this.waitAccount.set(id, accountId)
    const when = new Date(until).toLocaleString()
    if (this.store.data.settings.autoResume) {
      this.setStatus(id, 'waiting_limit', until)
      this.item(loc, 'system', `사용 가능한 계정이 없어 ${when}까지 대기한 뒤 자동으로 재개합니다.`)
      const delay = Math.min(Math.max(until - Date.now(), 0) + 1000, MAX_TIMER_MS)
      this.timers.set(id, setTimeout(() => this.wake(loc), delay))
    } else {
      this.setStatus(id, 'limited', until)
      this.item(loc, 'system', `사용량 한도에 도달했습니다(초기화 예정 ${when}). 자동 재개가 꺼져 있어 직접 메시지를 보내야 합니다.`)
    }
  }

  private wake(loc: Located): void {
    const id = loc.agent.id
    this.timers.delete(id)
    const now = Date.now()
    this.sweepResets() // 초기화 로그는 계정 단위로 sweepResets가 한 번만 기록
    this.notify.snapshot()

    const settings = this.store.data.settings
    const active = this.accounts.active()
    const decision = decideOnWake({ accounts: this.accounts.list(), currentId: active?.id, now, autoSwitch: settings.autoSwitch })
    if (decision.type === 'wait') {
      this.waitFor(loc, this.waitAccount.get(id) ?? '', decision.until)
      return
    }
    if (decision.type === 'stop') {
      this.setStatus(id, 'limited')
      return
    }
    const target = this.accounts.get(decision.accountId)
    if (active && target && target.id !== active.id) this.switchAccount(loc, active, target)
    const out = this.unsent.get(id) ?? { text: settings.resumeMessage, attachments: [] }
    this.unsent.delete(id)
    this.item(loc, 'system', `한도가 초기화되어 작업을 재개합니다: ${out.text}`)
    void this.execute(loc, out)
  }

  // ---------- 내부 유틸 ----------

  private locate(agentId: string): Located {
    const loc = this.store.findAgent(agentId)
    if (!loc) throw new Error('존재하지 않는 에이전트입니다.')
    return loc
  }

  private cancelTimer(agentId: string): void {
    const t = this.timers.get(agentId)
    if (t) clearTimeout(t)
    this.timers.delete(agentId)
  }

  /** 권한 승인·질문 대기 표시. 실행 중일 때만 반영하며, setStatus가 runtime을 덮어쓰므로 중단·오류·종료 시 자동으로 해제된다. */
  private setAwaiting(agentId: string, awaiting: boolean): void {
    const rt = this.store.runtime.get(agentId)
    if (!rt || rt.status !== 'running' || !!rt.awaiting === awaiting) return
    this.store.runtime.set(agentId, { ...rt, awaiting })
    this.notify.snapshot()
  }

  private setStatus(agentId: string, status: AgentStatus, waitUntil?: number): void {
    this.store.runtime.set(agentId, { status, waitUntil })
    this.notify.snapshot()
  }

  private onSubagent(agentId: string, ev: Extract<AgentEvent, { kind: 'subagent' }>): void {
    const list = this.subagents.get(agentId) ?? []
    if (ev.phase === 'started') {
      if (list.some((s) => s.id === ev.id)) return
      list.push({ id: ev.id, description: ev.description, type: ev.type, status: 'running', parentId: ev.parentId })
      this.subagents.set(agentId, list)
      if (ev.toolUseId) this.subByTool.set(ev.toolUseId, ev.id)
    } else {
      const sub = list.find((s) => s.id === ev.id)
      if (!sub || sub.status === ev.status) return
      sub.status = ev.status
    }
    this.notify.snapshot()
  }

  private clearSubagents(agentId: string): void {
    const ids = new Set((this.subagents.get(agentId) ?? []).map((s) => s.id))
    for (const id of ids) this.subItems.delete(id)
    for (const [tool, id] of this.subByTool) if (ids.has(id)) this.subByTool.delete(tool)
    this.subagents.delete(agentId)
  }

  /** 서브에이전트 대화 한 줄을 만들어 알린다(귀속 못 하는 메시지는 버린다) */
  private subItem(toolUseId: string, kind: ChatItem['kind'], text: string, tool?: string): void {
    const id = this.subByTool.get(toolUseId)
    if (!id) return
    const list = this.subItems.get(id) ?? []
    const item: ChatItem = { id: randomUUID(), ts: Date.now(), kind, text, tool }
    list.push(item)
    if (list.length > MAX_SUB_ITEMS) list.splice(0, list.length - MAX_SUB_ITEMS)
    this.subItems.set(id, list)
    this.notify.push({ type: 'item', agentId: id, item })
  }

  /** 서브에이전트 하나를 고쳐 쓰고, 바뀌었으면(변경 함수가 true) 스냅샷을 보낸다 */
  private setSubagent(agentId: string, subId: string | undefined, change: (s: SubagentMeta) => boolean): void {
    const sub = subId ? (this.subagents.get(agentId) ?? []).find((s) => s.id === subId) : undefined
    if (sub && change(sub)) this.notify.snapshot()
  }

  private setSubEffort(agentId: string, subId: string, level: string): void {
    this.setSubagent(agentId, subId, (s) => (s.effort === level ? false : ((s.effort = level), true)))
  }

  /** 실행이 끝났는데 아직 running인 서브에이전트는 중지로 표시 */
  private stopSubagents(agentId: string): void {
    const running = (this.subagents.get(agentId) ?? []).filter((s) => s.status === 'running')
    if (running.length === 0) return
    for (const s of running) s.status = 'stopped'
    this.notify.snapshot()
  }

  private setSession(agent: AgentRecord, sessionId: string): void {
    if (agent.sessionId === sessionId) return
    agent.sessionId = sessionId
    this.store.save()
  }

  /** 세션 제목이 바뀌면(/rename) 에이전트 이름도 같게 한다 */
  private setName(agent: AgentRecord, name: string): void {
    if (agent.name === name) return
    agent.name = name
    this.store.save()
    this.notify.snapshot()
  }

  private setModel(agent: AgentRecord, model: string | undefined): void {
    if (!model || agent.model === model) return
    agent.model = model
    this.store.save()
    this.notify.snapshot()
  }

  private setContext(agent: AgentRecord, percent: number, max: number | undefined): void {
    const p = Math.round(percent)
    const m = typeof max === 'number' && max > 0 ? max : agent.contextMax
    if (agent.contextPercent === p && agent.contextMax === m) return
    agent.contextPercent = p
    agent.contextMax = m
    this.store.save()
    this.notify.snapshot()
  }

  private setEffort(agent: AgentRecord, effort: string): void {
    if (agent.effort === effort) return
    agent.effort = effort
    this.store.save()
    this.notify.snapshot()
  }

  private item(loc: Located, kind: ChatItem['kind'], text: string, tool?: string, files?: string[], images?: string[]): void {
    const item = this.store.addItem(loc.agent, kind, text, tool, files, images)
    this.notify.push({ type: 'item', agentId: loc.agent.id, item })
  }
}
