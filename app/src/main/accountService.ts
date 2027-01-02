import fs from 'node:fs'
import path from 'node:path'
import type { ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { releaseDue } from '../core/resets'
import { applyRateLimit, limitedUntilFor, type RawRateLimit } from '../core/limits'
import type { Account, AccountPlan, Provider, UsageInfo } from '../shared/types'
import type { Store } from './store'
import { removeSafeSync } from './safeRemove'

/** 제공자별 계정 목록과 활성 계정의 저장 위치 */
const STORE_KEYS = {
  claude: { list: 'accounts', active: 'activeAccountId' },
  codex: { list: 'codexAccounts', active: 'activeCodexAccountId' },
  antigravity: { list: 'antigravityAccounts', active: 'activeAntigravityAccountId' }
} as const

/** 브라우저 로그인을 기다리는 최대 시간(Codex·Antigravity)과 넘겼을 때의 사유 */
export const LOGIN_TIMEOUT_MS = 10 * 60 * 1000
export const LOGIN_TIMEOUT_MESSAGE = '로그인 시간이 초과되었습니다.'

/** 로그인 진행 상태. 취소하면 cancelled가 서고 child를 끝낸다(Codex는 onCancel로 로그인 취소 요청) */
export interface PendingLogin {
  cancelled: boolean
  child?: ChildProcess
  onCancel?: () => void
}

/** queryStatus 결과. plan은 undefined=모름(유지), null=없음 확인(지움), 값=갱신 */
export interface AccountStatus {
  loggedIn: boolean
  email?: string
  plan?: AccountPlan | null
  planSessionId?: string
}

/**
 * 계정 목록·활성 계정·한도 상태를 관리한다. provider별로 저장 위치가 따로라(STORE_KEYS) 서비스끼리 서로 영향을 주지 않는다.
 * 실행 환경·로그인·상태·사용량 조회는 AI마다 달라 하위 서비스(claude/, codex/, antigravity/의 accountService)가 맡는다.
 */
export abstract class AccountService {
  private pending: PendingLogin | undefined
  /** 사용량 조회가 성공한 횟수와 계정별 마지막 성공의 순번: 늦게 끝난 실패가 더 새로운 성공을 덮지 않게 한다 */
  protected usageSuccesses = 0
  private lastUsageSuccess = new Map<string, number>()

  constructor(
    protected store: Store,
    protected accountsRoot: string,
    readonly provider: Provider,
    /** 사용자 스킬 폴더(~/.claude, ~/.codex)를 찾을 홈. 테스트에서 바꾼다 */
    protected userHome?: string
  ) {}

  list(): Account[] {
    return (this.store.data[STORE_KEYS[this.provider].list] ??= [])
  }

  private setList(accounts: Account[]): void {
    this.store.data[STORE_KEYS[this.provider].list] = accounts
  }

  private get activeId(): string | undefined {
    return this.store.data[STORE_KEYS[this.provider].active]
  }

  private set activeId(id: string | undefined) {
    this.store.data[STORE_KEYS[this.provider].active] = id
  }

  get(id: string): Account | undefined {
    return this.list().find((a) => a.id === id)
  }

  active(): Account | undefined {
    return this.get(this.activeId ?? '') ?? undefined
  }

  /** 계정 전용 환경변수: 로그인/세션 저장소를 계정 폴더로 분리한다 */
  abstract envFor(account: Account): Record<string, string | undefined>

  /** 앱이 만든 계정 폴더만 삭제한다(그 안의 로그인 정보도 함께 사라짐). */
  protected removeDir(configDir: string): void {
    const root = path.resolve(this.accountsRoot)
    const dir = path.resolve(configDir)
    if (path.dirname(dir) === root) removeSafeSync(dir)
  }

  remove(id: string): void {
    const account = this.get(id)
    if (!account) return
    const accounts = this.list()
    accounts.splice(accounts.indexOf(account), 1)
    if (this.activeId === id) this.activeId = accounts[0]?.id
    this.removeDir(account.configDir)
    this.store.save()
  }

  setActive(id: string): void {
    if (!this.get(id)) throw new Error('존재하지 않는 계정입니다.')
    this.activeId = id
    this.store.save()
  }

  /** 주어진 id 순서로 계정 순서를 바꾼다(목록에 없는 계정은 뒤에 그대로 둔다). 자동 전환 순서도 이 순서를 따른다. */
  reorder(ids: string[]): void {
    const byId = new Map(this.list().map((a) => [a.id, a]))
    const next = ids.flatMap((id) => byId.get(id) ?? [])
    for (const a of this.list()) if (!ids.includes(a.id)) next.push(a)
    this.setList(next)
    this.store.save()
  }

  get adding(): boolean {
    return this.pending !== undefined
  }

  /**
   * 새 계정 폴더에서 브라우저 로그인(runLogin)을 실행하고, 끝나면 상태 조회(queryStatus)로 성공을 판정한다.
   * 성공해야만 목록에 추가한다. 실패/취소면 폴더를 지우고 목록에는 남기지 않는다.
   * 반환: 성공 undefined, 취소 '', 실패 사유. 앱은 인증 정보를 읽거나 저장하지 않는다.
   */
  async addByLogin(onChange: () => void): Promise<string | undefined> {
    if (this.pending) return '이미 로그인 중입니다.'
    const id = randomUUID()
    const configDir = path.join(this.accountsRoot, id)
    const pending: PendingLogin = { cancelled: false }
    this.pending = pending
    fs.mkdirSync(configDir, { recursive: true })
    const candidate: Account = { id, name: '', configDir }
    onChange()
    try {
      const started = await this.runLogin(candidate, pending)
      if (pending.cancelled) {
        this.removeDir(configDir)
        return ''
      }
      if (started) {
        this.removeDir(configDir)
        return started
      }
      const status = await this.queryStatus(candidate)
      if (!status?.loggedIn) {
        this.removeDir(configDir)
        return '로그인이 완료되지 않았습니다.'
      }
      const used = new Set(this.list().map((a) => a.name))
      let n = 1
      while (used.has(`계정 ${n}`)) n++
      const account: Account = {
        id,
        name: `계정 ${n}`,
        configDir,
        email: status.email,
        loggedIn: true,
        ...(status.plan ? { plan: status.plan } : {}),
        ...(status.planSessionId ? { planSessionId: status.planSessionId } : {})
      }
      this.list().push(account)
      if (!this.activeId) this.activeId = id
      this.store.save()
      return undefined
    } catch (e) {
      this.removeDir(configDir)
      return (e as Error).message
    } finally {
      this.pending = undefined
      onChange()
    }
  }

  cancelLogin(): void {
    if (!this.pending) return
    this.pending.cancelled = true
    this.pending.child?.kill()
    this.pending.onCancel?.()
  }

  /** 브라우저 로그인을 실행하고 끝날 때까지 기다린다. 성공 undefined, 실패 사유(성공 여부는 호출한 쪽이 상태 조회로 판정) */
  protected abstract runLogin(candidate: Account, pending: PendingLogin): Promise<string | undefined>

  /** 로그인 여부와 표시용 이메일·요금제. 알 수 없으면(일시 오류) undefined */
  protected abstract queryStatus(account: Account): Promise<AccountStatus | undefined>

  async refreshStatus(id: string): Promise<void> {
    const account = this.get(id)
    if (!account) return
    const status = await this.queryStatus(account)
    if (!status) return // CLI 일시 오류면 기존 상태 유지
    account.loggedIn = status.loggedIn
    account.email = status.loggedIn ? (status.email ?? account.email) : undefined
    if (!status.loggedIn || status.plan === null) account.plan = undefined
    else if (status.plan !== undefined) account.plan = status.plan
    if (status.planSessionId !== undefined) account.planSessionId = status.planSessionId
    this.store.save()
  }

  /** 에이전트를 실행하지 않고 사용량을 조회해 반영한다(모델 호출 없음). 실패하면 기존 값을 유지하고 실패 시각을 남긴다 */
  abstract fetchUsage(id: string): Promise<void>

  /** 이미 정규화된 사용량(Codex)을 반영한다. replace면 전체 조회 결과라 이전 구간을 모두 바꾸고, 아니면 받은 구간만 덮어쓴다 */
  setUsage(id: string, usage: UsageInfo, replace = false): void {
    const account = this.get(id)
    if (!account) return
    account.usage = replace ? usage : { ...account.usage, ...usage }
    this.store.save()
  }

  /**
   * 사용량 조회의 성공 여부를 남긴다(세 AI 공통). 실패 시각보다 먼저 받은 구간은 화면에 '조회 실패'로 보인다.
   * since: 조회를 시작할 때의 usageSuccesses. 그 뒤에 성공한 조회가 있으면 이 실패는 버리고 false를 돌려준다
   */
  protected noteUsageResult(id: string, ok: boolean, since: number): boolean {
    const account = this.get(id)
    if (ok) this.lastUsageSuccess.set(id, ++this.usageSuccesses)
    else if ((this.lastUsageSuccess.get(id) ?? 0) > since) return false
    if (!account || (ok && account.usageFailedAt === undefined)) return true
    account.usageFailedAt = ok ? undefined : Date.now()
    this.store.save()
    return true
  }

  /** 구독 사용 불가 상태를 남기거나(시각) 지운다(undefined) */
  setBlocked(id: string, at: number | undefined): void {
    const account = this.get(id)
    if (!account || (at === undefined && account.subscriptionBlockedAt === undefined)) return
    account.subscriptionBlockedAt = at
    this.store.save()
  }

  markLimited(id: string, resetsAtMs: number | undefined, now: number): number {
    const account = this.get(id)
    const until = limitedUntilFor(resetsAtMs, now)
    if (account) {
      account.limitedUntil = until
      this.store.save()
    }
    return until
  }

  updateUsage(id: string, raw: RawRateLimit, now: number): void {
    const account = this.get(id)
    if (!account) return
    const next = applyRateLimit(account.usage, raw, now)
    if (next === account.usage) return
    account.usage = next
    this.store.save()
  }

  /** 초기화 시각이 지난 계정의 한도 상태를 해제한다. 계정당 한 번만 onReset이 호출된다. 사용량은 지우지 않는다(지난 구간은 0%로 보이고 재조회로 갱신) */
  clearExpired(now: number, onReset: (a: Account) => void): Account[] {
    const released = releaseDue(this.list(), now, onReset)
    if (released.length > 0) this.store.save()
    return released
  }
}
