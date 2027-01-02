import fs from 'node:fs'
import path from 'node:path'
import { execFile, spawn } from 'node:child_process'
import { query } from '@anthropic-ai/claude-agent-sdk'
import { isFreshReport, isReportFailed, mergeReportUsage, usageFromReport } from '../../core/limits'
import { planFromSubscriptionType } from '../../core/plan'
import type { Account } from '../../shared/types'
import { AccountService, type AccountStatus, type PendingLogin } from '../accountService'
import type { Store } from '../store'
import { syncAccountSkills } from '../userSkills'
import { resolveClaudePath } from './claudePath'

/** 구독 계정 로그인이 API 키/토큰 환경변수에 가려지지 않도록, 에이전트와 CLI 실행 환경에서 제거할 변수 */
const AUTH_ENV_VARS = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN']

/** 만료를 기록한 지 이만큼 안의 사용량 응답은 오류 전에 받은 값일 수 있다(CLI는 60초 안에는 서버에 다시 묻지 않는다) */
const BLOCKED_HOLD_MS = 60_000

/**
 * 컨텍스트 창(자동 압축 기준) 기본값. Agent SDK 0.3.355부터 1M 모델도 400K에서 압축하도록 바뀌어, 이전(0.3.325)과 같은 1M으로 되돌린다.
 * 모델의 실제 창이 더 작으면 CLI가 그 창으로 줄인다. 사용자가 환경변수로 정한 값은 그대로 둔다
 */
const AUTO_COMPACT_WINDOW = '1000000'

/** `<configDir>/.claude.json`에서 `oauthAccount.billingType`만 읽는다. 없거나 깨졌으면 undefined */
export function readClaudeBillingType(configDir: string): string | undefined {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(configDir, '.claude.json'), 'utf8')) as { oauthAccount?: { billingType?: unknown } }
    const billingType = parsed?.oauthAccount?.billingType
    return typeof billingType === 'string' ? billingType : undefined
  } catch {
    return undefined
  }
}

/** Claude 계정. 계정마다 CLAUDE_CONFIG_DIR 폴더를 따로 쓰고, 로그인·상태는 claude CLI, 사용량은 Agent SDK로 조회한다 */
export class ClaudeAccountService extends AccountService {
  constructor(store: Store, accountsRoot: string, userHome?: string) {
    super(store, accountsRoot, 'claude', userHome)
  }

  /** 계정 전용 환경변수: CLAUDE_CONFIG_DIR로 로그인/세션 저장소를 분리한다. */
  override envFor(account: Account): Record<string, string | undefined> {
    syncAccountSkills(account.configDir, '.claude', this.userHome)
    const env: Record<string, string | undefined> = { ...process.env, CLAUDE_CONFIG_DIR: account.configDir }
    env['CLAUDE_CODE_AUTO_COMPACT_WINDOW'] ??= AUTO_COMPACT_WINDOW
    for (const key of AUTH_ENV_VARS) delete env[key]
    return env
  }

  /** 브라우저 로그인을 실행하고 끝날 때까지 기다린다. 성공 undefined, 실패 사유(성공 여부는 호출한 쪽이 상태 조회로 판정) */
  protected override runLogin(candidate: Account, pending: PendingLogin): Promise<string | undefined> {
    return new Promise((resolve) => {
      const child = spawn(resolveClaudePath(), ['auth', 'login'], { env: this.envFor(candidate), windowsHide: true, stdio: 'ignore' })
      pending.child = child
      child.once('error', (e) => resolve(`claude를 실행할 수 없습니다: ${e.message}`))
      child.once('exit', () => resolve(undefined))
    })
  }

  /** `claude auth status`(JSON)로 로그인 여부와 표시용 이메일·요금제만 읽는다. */
  protected override queryStatus(account: Account): Promise<AccountStatus | undefined> {
    return new Promise((resolve) => {
      execFile(resolveClaudePath(), ['auth', 'status'], { env: this.envFor(account), windowsHide: true, timeout: 20000 }, (error, stdout) => {
        try {
          const json = JSON.parse(String(stdout)) as { authMethod?: string; email?: string; subscriptionType?: unknown }
          const loggedIn = json.authMethod !== undefined && json.authMethod !== 'none'
          const plan = loggedIn && 'subscriptionType' in json ? planFromSubscriptionType(json.subscriptionType) : undefined
          resolve({ loggedIn, email: loggedIn && typeof json.email === 'string' ? json.email : undefined, ...(plan !== undefined ? { plan } : {}) })
        } catch {
          resolve(error ? undefined : { loggedIn: true }) // JSON을 못 읽으면 종료 코드(0=로그인)로 판단, 실행 실패는 알 수 없음
        }
      })
    })
  }

  /**
   * 에이전트를 실행하지 않고 사용량(요금제의 모든 구간)을 조회한다.
   * 입력이 오지 않는 세션을 열어 SDK의 usage_EXPERIMENTAL...(/usage의 데이터)만 호출한다. 모델 호출은 없다.
   * 실험적 API라 SDK 업데이트 때 바뀔 수 있다. 실패하면 기존 값을 유지하고 실패 시각을 남긴다.
   */
  override async fetchUsage(id: string): Promise<void> {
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
      if (failed) this.recordUsageFailure(id, account.configDir, since)
      else this.noteUsageResult(id, true, since)
      const blockedAt = account.subscriptionBlockedAt
      if (isFreshReport(report.rate_limits) && blockedAt !== undefined && Date.now() - blockedAt > BLOCKED_HOLD_MS) this.setBlocked(id, undefined)
    } catch (e) {
      console.error('사용량 조회 실패', (e as Error).message)
      this.recordUsageFailure(id, account.configDir, since)
    } finally {
      clearTimeout(timer)
      q.close()
    }
  }

  /** 사용량 조회 실패를 기록하고, stale 실패가 아니면 billingType='none'일 때 만료로 표시한다 */
  private recordUsageFailure(id: string, configDir: string, since: number): void {
    const noted = this.noteUsageResult(id, false, since)
    const account = this.get(id)
    if (noted && account && account.subscriptionBlockedAt === undefined && readClaudeBillingType(configDir) === 'none') {
      this.setBlocked(id, Date.now())
    }
  }
}
