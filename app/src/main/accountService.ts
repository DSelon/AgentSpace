import fs from 'node:fs'
import path from 'node:path'
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { resolveClaudePath } from './claude/claudePath'
import { query } from '@anthropic-ai/claude-agent-sdk'
import { randomUUID } from 'node:crypto'
import { releaseDue } from '../core/resets'
import { applyRateLimit, isFreshReport, isReportFailed, limitedUntilFor, mergeReportUsage, usageFromReport, type RawRateLimit } from '../core/limits'
import type { Account, Provider, UsageInfo } from '../shared/types'
import type { Store } from './store'
import { syncAccountSkills } from './userSkills'
import { removeSafeSync } from './safeRemove'

/** 구독 계정 로그인이 API 키/토큰 환경변수에 가려지지 않도록, 에이전트와 CLI 실행 환경에서 제거할 변수 */
const AUTH_ENV_VARS = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN']

/** 만료를 기록한 지 이만큼 안의 사용량 응답은 오류 전에 받은 값일 수 있다(CLI는 60초 안에는 서버에 다시 묻지 않는다) */
const BLOCKED_HOLD_MS = 60_000

/**
 * 컨텍스트 창(자동 압축 기준) 기본값. Agent SDK 0.3.355부터 1M 모델도 400K에서 압축하도록 바뀌어, 이전(0.3.325)과 같은 1M으로 되돌린다.
 * 모델의 실제 창이 더 작으면 CLI가 그 창으로 줄인다. 사용자가 환경변수로 정한 값은 그대로 둔다
 */
const AUTO_COMPACT_WINDOW = '1000000'

/** 로그인 진행 상태. 취소하면 cancelled가 서고 child를 끝낸다(Codex는 onCancel로 로그인 취소 요청) */
export interface PendingLogin {
  cancelled: boolean
  child?: ChildProcess
  onCancel?: () => void
}

/**
 * 계정 목록·활성 계정·한도 상태를 관리한다. provider별로 저장 위치가 따로라(Claude: accounts, Codex: codexAccounts, Antigravity: antigravityAccounts) 서비스끼리 서로 영향을 주지 않는다.
 * Codex·Antigravity는 하위 서비스가 로그인·상태·사용량 조회만 바꾼다.
 */
export class AccountService {
  private pending: PendingLogin | undefined
  /** 사용량 조회가 성공한 횟수와 계정별 마지막 성공의 순번: 늦게 끝난 실패가 더 새로운 성공을 덮지 않게 한다 */
  protected usageSuccesses = 0
  private lastUsageSuccess = new Map<string, number>()

  constructor(
    protected store: Store,
    protected accountsRoot: string,
    readonly provider: Provider = 'claude',
    /** 사용자 스킬 폴더(~/.claude, ~/.codex)를 찾을 홈. 테스트에서 바꾼다 */
    protected userHome?: string
  ) {}

  list(): Account[] {
    const d = this.store.data
    return this.provider === 'codex' ? (d.codexAccounts ??= []) : this.provider === 'antigravity' ? (d.antigravityAccounts ??= []) : d.accounts
  }

  private setList(accounts: Account[]): void {
    const d = this.store.data
    if (this.provider === 'codex') d.codexAccounts = accounts
    else if (this.provider === 'antigravity') d.antigravityAccounts = accounts
    else d.accounts = accounts
  }

  private get activeId(): string | undefined {
    const d = this.store.data
    return this.provider === 'codex' ? d.activeCodexAccountId : this.provider === 'antigravity' ? d.activeAntigravityAccountId : d.activeAccountId
  }

  private set activeId(id: string | undefined) {
    const d = this.store.data
    if (this.provider === 'codex') d.activeCodexAccountId = id
    else if (this.provider === 'antigravity') d.activeAntigravityAccountId = id
    else d.activeAccountId = id
  }

  get(id: string): Account | undefined {
    return this.list().find((a) => a.id === id)
  }

  active(): Account | undefined {
    return this.get(this.activeId ?? '') ?? undefined
  }

  /** 계정 전용 환경변수: CLAUDE_CONFIG_DIR로 로그인/세션 저장소를 분리한다. */
  envFor(account: Account): Record<string, string | undefined> {
    syncAccountSkills(account.configDir, '.claude', this.userHome)
    const env: Record<string, string | undefined> = { ...process.env, CLAUDE_CONFIG_DIR: account.configDir }
    env['CLAUDE_CODE_AUTO_COMPACT_WINDOW'] ??= AUTO_COMPACT_WINDOW
    for (const key of AUTH_ENV_VARS) delete env[key]
    return env
  }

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
   * 새 계정 폴더에서 `claude auth login`(브라우저 로그인)을 실행하고, 끝나면 `claude auth status`로 성공을 판정한다.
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
      const account: Account = { id, name: `계정 ${n}`, configDir, email: status.email, loggedIn: true }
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
  protected runLogin(candidate: Account, pending: PendingLogin): Promise<string | undefined> {
    return new Promise((resolve) => {
      const child = spawn(resolveClaudePath(), ['auth', 'login'], { env: this.envFor(candidate), windowsHide: true, stdio: 'ignore' })
      pending.child = child
      child.once('error', (e) => resolve(`claude를 실행할 수 없습니다: ${e.message}`))
      child.once('exit', () => resolve(undefined))
    })
  }

  /** `claude auth status`(JSON)로 로그인 여부와 표시용 이메일만 읽는다. */
  protected queryStatus(account: Account): Promise<{ loggedIn: boolean; email?: string } | undefined> {
    return new Promise((resolve) => {
      execFile(resolveClaudePath(), ['auth', 'status'], { env: this.envFor(account), windowsHide: true, timeout: 20000 }, (error, stdout) => {
        try {
          const json = JSON.parse(String(stdout)) as { authMethod?: string; email?: string }
          const loggedIn = json.authMethod !== undefined && json.authMethod !== 'none'
          resolve({ loggedIn, email: loggedIn && typeof json.email === 'string' ? json.email : undefined })
        } catch {
          resolve(error ? undefined : { loggedIn: true }) // JSON을 못 읽으면 종료 코드(0=로그인)로 판단, 실행 실패는 알 수 없음
        }
      })
    })
  }

  async refreshStatus(id: string): Promise<void> {
    const account = this.get(id)
    if (!account) return
    const status = await this.queryStatus(account)
    if (!status) return // CLI 일시 오류면 기존 상태 유지
    account.loggedIn = status.loggedIn
    account.email = status.loggedIn ? (status.email ?? account.email) : undefined
    this.store.save()
  }

  /**
   * 에이전트를 실행하지 않고 사용량(요금제의 모든 구간)을 조회한다.
   * 입력이 오지 않는 세션을 열어 SDK의 usage_EXPERIMENTAL...(/usage의 데이터)만 호출한다. 모델 호출은 없다.
   * 실험적 API라 SDK 업데이트 때 바뀔 수 있다. 실패하면 기존 값을 유지하고 실패 시각을 남긴다.
   */
  async fetchUsage(id: string): Promise<void> {
    const account = this.get(id)
    if (!account?.loggedIn) return
    const since = this.usageSuccesses
    const idle = (async function* (): AsyncGenerator<never> {
      await new Promise(() => undefined)
    })()
    fs.mkdirSync(this.accountsRoot, { recursive: true })
    const q = query({ prompt: idle, options: { cwd: this.accountsRoot, env: this.envFor(account), persistSession: false, pathToClaudeCodeExecutable: resolveClaudePath() } })
    let timer: NodeJS.Timeout | undefined
    try {
      const report = await Promise.race([
        q.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('시간 초과')), 30000)
        })
      ])
      // 실패하면 CLI가 돌려준 이전 값은 반영하지 않는다
      const failed = isReportFailed(report)
      const info = failed ? undefined : usageFromReport(report.rate_limits, Date.now())
      if (info && this.get(id)) {
        account.usage = mergeReportUsage(account.usage, info)
        this.store.save()
      }
      this.noteUsageResult(id, !failed, since)
      const blockedAt = account.subscriptionBlockedAt
      if (isFreshReport(report.rate_limits) && blockedAt !== undefined && Date.now() - blockedAt > BLOCKED_HOLD_MS) this.setBlocked(id, undefined)
    } catch (e) {
      console.error('사용량 조회 실패', (e as Error).message)
      this.noteUsageResult(id, false, since)
    } finally {
      clearTimeout(timer)
      q.close()
    }
  }

  /** 이미 정규화된 사용량(Codex)을 반영한다. replace면 전체 조회 결과라 이전 구간을 모두 바꾸고, 아니면 받은 구간만 덮어쓴다 */
  setUsage(id: string, usage: UsageInfo, replace = false): void {
    const account = this.get(id)
    if (!account) return
    account.usage = replace ? usage : { ...account.usage, ...usage }
    this.store.save()
  }

  /**
   * 사용량 조회의 성공 여부를 남긴다(세 AI 공통). 실패 시각보다 먼저 받은 구간은 화면에 '조회 실패'로 보인다.
   * since: 조회를 시작할 때의 usageSuccesses. 그 뒤에 성공한 조회가 있으면 이 실패는 버린다
   */
  protected noteUsageResult(id: string, ok: boolean, since: number): void {
    const account = this.get(id)
    if (ok) this.lastUsageSuccess.set(id, ++this.usageSuccesses)
    else if ((this.lastUsageSuccess.get(id) ?? 0) > since) return
    if (!account || (ok && account.usageFailedAt === undefined)) return
    account.usageFailedAt = ok ? undefined : Date.now()
    this.store.save()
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
