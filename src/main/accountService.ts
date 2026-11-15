import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { query } from '@anthropic-ai/claude-agent-sdk'
import { randomUUID } from 'node:crypto'
import { releaseDue } from '../core/resets'
import { applyRateLimit, limitedUntilFor, usageFromReport, type RawRateLimit } from '../core/limits'
import type { Account } from '../shared/types'
import type { Store } from './store'

/** 구독 계정 로그인이 API 키/토큰 환경변수에 가려지지 않도록, 에이전트와 CLI 실행 환경에서 제거할 변수 */
const AUTH_ENV_VARS = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN']

/**
 * claude 실행 파일 위치. PATH에 없어도 되도록 순서대로 찾는다:
 * 1) Agent SDK가 번들한 바이너리(에이전트 실행과 같은 버전) 2) 설치 경로(~/.local/bin) 3) PATH의 'claude'
 */
export function resolveClaudePath(): string {
  const exe = process.platform === 'win32' ? 'claude.exe' : 'claude'
  try {
    const pkg = createRequire(import.meta.url).resolve(`@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}/package.json`)
    const bundled = path.join(path.dirname(pkg), exe)
    if (fs.existsSync(bundled)) return bundled
  } catch {
    // 번들 패키지가 없으면 다음 후보
  }
  const installed = path.join(os.homedir(), '.local', 'bin', exe)
  return fs.existsSync(installed) ? installed : 'claude'
}

export class AccountService {
  private pending: { cancelled: boolean; child?: ChildProcess } | undefined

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

  /** 앱이 만든 계정 폴더만 삭제한다(그 안의 로그인 정보도 함께 사라짐). */
  private removeDir(configDir: string): void {
    const root = path.resolve(this.accountsRoot)
    const dir = path.resolve(configDir)
    if (path.dirname(dir) === root) fs.rmSync(dir, { recursive: true, force: true })
  }

  remove(id: string): void {
    const account = this.get(id)
    if (!account) return
    const accounts = this.store.data.accounts
    accounts.splice(accounts.indexOf(account), 1)
    if (this.store.data.activeAccountId === id) this.store.data.activeAccountId = accounts[0]?.id
    this.removeDir(account.configDir)
    this.store.save()
  }

  setActive(id: string): void {
    if (!this.get(id)) throw new Error('존재하지 않는 계정입니다.')
    this.store.data.activeAccountId = id
    this.store.save()
  }

  /** 주어진 id 순서로 계정 순서를 바꾼다(목록에 없는 계정은 뒤에 그대로 둔다). 자동 전환 순서도 이 순서를 따른다. */
  reorder(ids: string[]): void {
    const byId = new Map(this.list().map((a) => [a.id, a]))
    const next = ids.flatMap((id) => byId.get(id) ?? [])
    for (const a of this.list()) if (!ids.includes(a.id)) next.push(a)
    this.store.data.accounts = next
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
    const pending: { cancelled: boolean; child?: ChildProcess } = { cancelled: false }
    this.pending = pending
    fs.mkdirSync(configDir, { recursive: true })
    const candidate: Account = { id, name: '', configDir }
    onChange()
    try {
      const started = await new Promise<string | undefined>((resolve) => {
        const child = spawn(resolveClaudePath(), ['auth', 'login'], { env: this.envFor(candidate), windowsHide: true, stdio: 'ignore' })
        pending.child = child
        child.once('error', (e) => resolve(`claude를 실행할 수 없습니다: ${e.message}`))
        child.once('exit', () => resolve(undefined))
      })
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
      this.store.data.accounts.push(account)
      if (!this.store.data.activeAccountId) this.store.data.activeAccountId = id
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
  }

  /** `claude auth status`(JSON)로 로그인 여부와 표시용 이메일만 읽는다. */
  private queryStatus(account: Account): Promise<{ loggedIn: boolean; email?: string } | undefined> {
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
   * 에이전트를 실행하지 않고 사용량(5시간/주간)을 조회한다.
   * 입력이 오지 않는 세션을 열어 SDK의 usage_EXPERIMENTAL...(/usage의 데이터)만 호출한다. 모델 호출은 없다.
   * 실험적 API라 SDK 업데이트 때 바뀔 수 있다. 실패하면 기존 값을 유지한다.
   */
  async fetchUsage(id: string): Promise<void> {
    const account = this.get(id)
    if (!account?.loggedIn) return
    const idle = (async function* (): AsyncGenerator<never> {
      await new Promise(() => undefined)
    })()
    fs.mkdirSync(this.accountsRoot, { recursive: true })
    const q = query({ prompt: idle, options: { cwd: this.accountsRoot, env: this.envFor(account), persistSession: false } })
    let timer: NodeJS.Timeout | undefined
    try {
      const report = await Promise.race([
        q.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('시간 초과')), 30000)
        })
      ])
      const info = usageFromReport(report.rate_limits, Date.now())
      if (info && this.get(id)) {
        account.usage = { ...account.usage, ...info }
        this.store.save()
      }
    } catch (e) {
      console.error('사용량 조회 실패', (e as Error).message)
    } finally {
      clearTimeout(timer)
      q.close()
    }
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
