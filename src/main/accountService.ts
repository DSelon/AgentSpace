import fs from 'node:fs'
import path from 'node:path'
import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { releaseDue } from '../core/resets'
import { applyRateLimit, limitedUntilFor, type RawRateLimit } from '../core/limits'
import type { Account } from '../shared/types'
import type { Store } from './store'

/** 구독 계정 로그인이 API 키/토큰 환경변수에 가려지지 않도록, 에이전트와 CLI 실행 환경에서 제거할 변수 */
const AUTH_ENV_VARS = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN']

const useShell = process.platform === 'win32' // claude.cmd 같은 래퍼를 PATH에서 찾기 위함. 인자는 고정값만 쓴다.

export class AccountService {
  constructor(
    private store: Store,
    private accountsRoot: string
  ) {}

  list(): Account[] {
    return this.store.data.accounts
  }

  get(id: string): Account | undefined {
    return this.list().find((a) => a.id === id)
  }

  active(): Account | undefined {
    return this.get(this.store.data.activeAccountId ?? '') ?? undefined
  }

  /** 계정 전용 환경변수: CLAUDE_CONFIG_DIR로 로그인/세션 저장소를 분리한다. */
  envFor(account: Account): Record<string, string | undefined> {
    const env: Record<string, string | undefined> = { ...process.env, CLAUDE_CONFIG_DIR: account.configDir }
    for (const key of AUTH_ENV_VARS) delete env[key]
    return env
  }

  /** 이름은 내부용 자동 이름('계정 N')이다. 화면에는 로그인 후 이메일이 대신 표시된다. */
  add(): Account {
    const used = new Set(this.list().map((a) => a.name))
    let n = 1
    while (used.has(`계정 ${n}`)) n++
    const name = `계정 ${n}`
    const id = randomUUID()
    const configDir = path.join(this.accountsRoot, id)
    fs.mkdirSync(configDir, { recursive: true })
    const account: Account = { id, name, configDir }
    this.store.data.accounts.push(account)
    if (!this.store.data.activeAccountId) this.store.data.activeAccountId = id
    this.store.save()
    return account
  }

  /** 앱이 만든 계정 폴더만 삭제한다(그 안의 로그인 정보도 함께 사라짐). */
  remove(id: string): void {
    const account = this.get(id)
    if (!account) return
    const accounts = this.store.data.accounts
    accounts.splice(accounts.indexOf(account), 1)
    if (this.store.data.activeAccountId === id) this.store.data.activeAccountId = accounts[0]?.id
    const root = path.resolve(this.accountsRoot)
    const dir = path.resolve(account.configDir)
    if (path.dirname(dir) === root) fs.rmSync(dir, { recursive: true, force: true })
    this.store.save()
  }

  setActive(id: string): void {
    if (!this.get(id)) throw new Error('존재하지 않는 계정입니다.')
    this.store.data.activeAccountId = id
    this.store.save()
  }

  /**
   * 브라우저 로그인 창이 열리는 `claude auth login`을 계정 폴더 기준으로 실행한다.
   * 앱은 인증 정보를 읽거나 저장하지 않는다. 종료 후 `claude auth status`로 상태만 갱신한다.
   * claude CLI가 PATH에 없으면 오류 메시지를 반환한다.
   */
  login(id: string, onDone: () => void): Promise<string | undefined> {
    const account = this.get(id)
    if (!account) return Promise.resolve('존재하지 않는 계정입니다.')
    return new Promise((resolve) => {
      const child = spawn('claude', ['auth', 'login'], { env: this.envFor(account), shell: useShell, windowsHide: true, stdio: 'ignore' })
      let settled = false
      child.once('error', (e) => {
        if (settled) return
        settled = true
        resolve(`claude CLI를 실행할 수 없습니다(PATH 확인 필요): ${e.message}`)
      })
      child.once('spawn', () => {
        if (settled) return
        settled = true
        resolve(undefined)
      })
      child.once('exit', () => {
        void this.refreshStatus(id).then(onDone)
      })
    })
  }

  /** `claude auth status`(JSON)로 로그인 여부와 표시용 이메일만 읽는다. */
  refreshStatus(id: string): Promise<void> {
    const account = this.get(id)
    if (!account) return Promise.resolve()
    return new Promise((resolve) => {
      execFile(
        'claude',
        ['auth', 'status'],
        { env: this.envFor(account), shell: useShell, windowsHide: true, timeout: 20000 },
        (error, stdout) => {
          let loggedIn = false
          let email = account.email // JSON을 못 읽은 경우(CLI 일시 오류 등) 기존 이메일 유지
          try {
            const json = JSON.parse(String(stdout)) as { authMethod?: string; email?: string }
            loggedIn = json.authMethod !== undefined && json.authMethod !== 'none'
            email = loggedIn && typeof json.email === 'string' ? json.email : undefined
          } catch {
            loggedIn = !error // JSON을 못 읽으면 종료 코드(0=로그인)로 판단
          }
          account.loggedIn = loggedIn
          account.email = email
          this.store.save()
          resolve()
        }
      )
    })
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

  /** 초기화 시각이 지난 계정의 한도 상태를 해제한다. 계정당 한 번만 onReset이 호출된다. */
  clearExpired(now: number, onReset: (a: Account) => void): Account[] {
    const released = releaseDue(this.list(), now, (a) => {
      a.usage = undefined // 초기화 후의 값은 다음 이벤트가 올 때까지 알 수 없음
      onReset(a)
    })
    if (released.length > 0) this.store.save()
    return released
  }
}
