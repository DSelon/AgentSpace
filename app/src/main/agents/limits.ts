import { accountLabel } from '../../core/accountLabel'
import { decideOnLimit } from '../../core/limitFlow'
import { isLimited } from '../../core/limits'
import { nextResetAt } from '../../core/resets'
import type { Account } from '../../shared/types'
import type { AccountService } from '../accountService'
import type { AgentRecord } from '../store'
import type { AgentState, Notify } from './state'
import type { Located, Outgoing, ProviderAdapter } from './types'

const MAX_TIMER_MS = 2 ** 31 - 1

export interface LimitDeps {
  state: AgentState
  notify: Notify
  adapterOf(agent: AgentRecord): ProviderAdapter
  /** 계정 서비스 전부(제공자마다 하나) */
  services: AccountService[]
  /** 한도 때문에 시작하지 못한 사용자 메시지(에이전트 id별). 자동 재개 때 재개 메시지 대신 보낸다 */
  unsent: Map<string, Outgoing>
  closeSession(agentId: string): void
  dispatch(loc: Located, out: Outgoing): Promise<void>
}

/** 사용량 한도: 도달 기록 → 계정 전환 또는 초기화까지 대기 → 자동 재개 */
export class LimitHandler {
  /** 에이전트별 자동 재개 타이머 */
  private timers = new Map<string, NodeJS.Timeout>()
  private resetTimer: NodeJS.Timeout | undefined

  constructor(private d: LimitDeps) {}

  /**
   * limitedUntil이 지난 계정을 해제하고(사용량은 바로 다시 조회), 다음 초기화 시각에 다시 실행되도록 타이머를 건다.
   * 앱 시작 시, 한도 도달 직후, 대기 해제 시 호출한다.
   */
  sweepResets(): void {
    const now = Date.now()
    let any = false
    for (const svc of this.d.services) {
      const released = svc.clearExpired(now, (a) => void svc.fetchUsage(a.id).then(() => this.d.notify.snapshot()))
      if (released.length > 0) any = true
    }
    if (any) this.d.notify.snapshot()
    clearTimeout(this.resetTimer)
    const next = nextResetAt(this.d.services.flatMap((s) => s.list()), now)
    if (next !== undefined) {
      this.resetTimer = setTimeout(() => this.sweepResets(), Math.min(next - now + 500, MAX_TIMER_MS))
    }
  }

  cancelTimer(agentId: string): void {
    const t = this.timers.get(agentId)
    if (t) clearTimeout(t)
    this.timers.delete(agentId)
  }

  shutdown(): void {
    clearTimeout(this.resetTimer)
    for (const t of this.timers.values()) clearTimeout(t)
    this.timers.clear()
  }

  /** 작업 중 한도 도달: 기록하고 계정 전환 또는 대기를 결정한다. 전환되면 새 계정의 프로세스로 작업을 이어간다. */
  async onLimit(loc: Located, account: Account, resetsAt: number | undefined): Promise<void> {
    const adapter = this.d.adapterOf(loc.agent)
    const accounts = adapter.accounts!
    // 이벤트에 초기화 시각이 없으면 한도 조회로 알아낸다(없으면 기본 대기)
    if (resetsAt === undefined && adapter.limitResetsAt) resetsAt = await adapter.limitResetsAt(account.id)
    const until = accounts.markLimited(account.id, resetsAt, Date.now())
    this.d.state.store.addLog(loc.project, {
      kind: 'limit_reached',
      text: `사용량 한도 도달: ${accountLabel(account)} (초기화 예정 ${new Date(until).toLocaleString()})`,
      agentName: loc.agent.name,
      agentId: loc.agent.id
    })
    this.sweepResets() // 다음 초기화 시각에 맞춰 타이머 설정
    this.d.notify.snapshot()
    const switched = this.afterLimit(loc, account, true)
    this.d.closeSession(loc.agent.id)
    if (!switched) return
    const out = this.resumeMessage()
    this.d.state.item(loc, 'system', `계정 전환 후 작업을 이어갑니다.\n${out.text}`)
    await this.d.dispatch(loc, out)
  }

  /** 이미 한도인 계정이 활성 상태에서 보낸 메시지: 전환하지 않고 그 계정 초기화까지 대기(전환은 새로 한도에 도달한 onLimit에서만) */
  park(loc: Located, account: Account, out: Outgoing): void {
    this.d.unsent.set(loc.agent.id, out)
    this.afterLimit(loc, account, false)
  }

  private resumeMessage(): Outgoing {
    return { text: this.d.state.store.data.settings.resumeMessage, attachments: [] }
  }

  /** 한도 도달 후 결정에 따라 전환하거나 대기한다. 전환했으면 true. allowSwitch=false면 대기만 한다. */
  private afterLimit(loc: Located, account: Account, allowSwitch: boolean): boolean {
    const accounts = this.d.adapterOf(loc.agent).accounts!
    const decision = decideOnLimit({
      accounts: accounts.list(),
      limitedId: account.id,
      now: Date.now(),
      autoSwitch: allowSwitch && this.d.state.store.data.settings.autoSwitch
    })
    if (decision.type === 'switch') {
      const to = accounts.get(decision.toId)
      if (to) {
        this.switchAccount(loc, accounts, account, to)
        return true
      }
    }
    if (decision.type === 'wait') {
      this.waitFor(loc, decision.until)
    } else {
      this.d.state.setStatus(loc.agent.id, 'limited')
      this.d.state.item(loc, 'system', '사용량 한도에 도달했지만 초기화 시각을 알 수 없어 자동 대기하지 않습니다.')
    }
    return false
  }

  private switchAccount(loc: Located, accounts: AccountService, from: Account, to: Account): void {
    if (accounts.active()?.id === to.id) return
    accounts.setActive(to.id) // 대화 기록은 세션을 새로 열 때 prepareTranscript가 옮긴다
    this.d.state.store.addLog(loc.project, { kind: 'account_switch', text: `계정 전환: ${accountLabel(from)} → ${accountLabel(to)}`, agentName: loc.agent.name, agentId: loc.agent.id })
    this.d.notify.snapshot()
  }

  private waitFor(loc: Located, until: number): void {
    const { state } = this.d
    const id = loc.agent.id
    this.cancelTimer(id)
    const when = new Date(until).toLocaleString()
    if (state.store.data.settings.autoResume) {
      state.setStatus(id, 'waiting_limit')
      state.item(loc, 'system', `${when}까지 대기한 뒤 자동으로 재개합니다.`)
      const delay = Math.min(Math.max(until - Date.now(), 0) + 1000, MAX_TIMER_MS)
      this.timers.set(id, setTimeout(() => this.wake(loc), delay))
    } else {
      state.setStatus(id, 'limited')
      state.item(loc, 'system', `사용량 한도에 도달했습니다(초기화 예정 ${when}). 자동 재개가 꺼져 있어 직접 메시지를 보내야 합니다.`)
    }
  }

  private wake(loc: Located): void {
    const id = loc.agent.id
    this.timers.delete(id)
    const now = Date.now()
    this.sweepResets() // 초기화 로그는 계정 단위로 sweepResets가 한 번만 기록
    this.d.notify.snapshot()

    // 재전환 없이 재개만: 활성 계정이 아직 한도면 그 계정 초기화 시각까지 다시 대기한다.
    const active = this.d.adapterOf(loc.agent).accounts?.active()
    if (active && isLimited(active, now) && active.limitedUntil !== undefined) {
      this.waitFor(loc, active.limitedUntil)
      return
    }
    const out = this.d.unsent.get(id) ?? this.resumeMessage()
    this.d.unsent.delete(id)
    this.d.state.item(loc, 'system', `한도가 초기화되어 작업을 재개합니다\n${out.text}`)
    void this.d.dispatch(loc, out)
  }
}
