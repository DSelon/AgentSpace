import fs from 'node:fs'
import path from 'node:path'
import { codexModelName } from '../../core/modelName'
import { usageFromCodexRead } from '../../core/codexUsage'
import { planFromSubscriptionType } from '../../core/plan'
import type { Account, CodexModelInfo } from '../../shared/types'
import { AccountService, LOGIN_TIMEOUT_MESSAGE, LOGIN_TIMEOUT_MS, type AccountStatus, type PendingLogin } from '../accountService'
import { APP_VERSION } from '../appVersion'
import type { Store } from '../store'
import { syncAccountSkills } from '../userSkills'
import { CodexRpc, spawnCodexTransport } from './rpc'

/** 구독 로그인이 API 키 환경변수에 가려지지 않도록 Codex 실행 환경에서 제거할 변수 */
const AUTH_ENV_VARS = ['OPENAI_API_KEY', 'CODEX_API_KEY']

export interface CodexAccountOptions {
  /** 로그인 주소를 기본 브라우저로 연다 */
  openUrl(url: string): void
  /** 계정 폴더 환경으로 app-server를 띄운다(테스트는 가짜). 기본은 실제 codex app-server */
  connect?(env: NodeJS.ProcessEnv): CodexRpc
}

type Obj = Record<string, unknown>

/**
 * Codex 계정. 계정마다 CODEX_HOME 폴더를 따로 쓰고, 로그인·상태·사용량은 codex app-server의
 * account/login/start, account/read, account/rateLimits/read로 처리한다. 앱은 인증 정보(auth.json 등)를 읽거나 저장하지 않는다.
 */
export class CodexAccountService extends AccountService {
  constructor(
    store: Store,
    accountsRoot: string,
    private codex: CodexAccountOptions,
    userHome?: string
  ) {
    super(store, accountsRoot, 'codex', userHome)
  }

  /** 계정 전용 환경변수: CODEX_HOME으로 로그인/세션 저장소를 분리한다. */
  override envFor(account: Account): Record<string, string | undefined> {
    syncAccountSkills(account.configDir, '.codex', this.userHome)
    const env: Record<string, string | undefined> = { ...process.env, CODEX_HOME: account.configDir }
    for (const key of AUTH_ENV_VARS) delete env[key]
    return env
  }

  private async open(account: Pick<Account, 'configDir'>): Promise<CodexRpc> {
    fs.mkdirSync(account.configDir, { recursive: true })
    const env = this.envFor(account as Account) as NodeJS.ProcessEnv
    const rpc = this.codex.connect ? this.codex.connect(env) : new CodexRpc(spawnCodexTransport(env))
    try {
      await rpc.initialize(APP_VERSION)
    } catch (e) {
      rpc.close()
      throw e
    }
    return rpc
  }

  protected override async runLogin(candidate: Account, pending: PendingLogin): Promise<string | undefined> {
    let rpc: CodexRpc
    try {
      rpc = await this.open(candidate)
    } catch (e) {
      return 'codex를 실행할 수 없습니다: ' + (e as Error).message
    }
    let loginId: string | undefined
    pending.onCancel = () => {
      if (loginId) void rpc.request('account/login/cancel', { loginId }, 3000).catch(() => undefined)
      rpc.close()
    }
    try {
      const done = new Promise<string | undefined>((resolve) => {
        const timer = setTimeout(() => resolve(LOGIN_TIMEOUT_MESSAGE), LOGIN_TIMEOUT_MS)
        timer.unref?.()
        rpc.onNotification((method, params) => {
          if (method !== 'account/login/completed') return
          clearTimeout(timer)
          const p = (params ?? {}) as Obj
          resolve(p.success === true ? undefined : String(p.error ?? '로그인에 실패했습니다.'))
        })
        rpc.onClose(() => {
          clearTimeout(timer)
          resolve(pending.cancelled ? undefined : '로그인 중 Codex가 종료되었습니다.')
        })
      })
      const res = await rpc.request<Obj>('account/login/start', { type: 'chatgpt' })
      loginId = typeof res.loginId === 'string' ? res.loginId : undefined
      if (typeof res.authUrl !== 'string') return '로그인 주소를 받지 못했습니다.'
      this.codex.openUrl(res.authUrl)
      return await done
    } catch (e) {
      return (e as Error).message
    } finally {
      rpc.close()
    }
  }

  protected override async queryStatus(account: Account): Promise<AccountStatus | undefined> {
    let rpc: CodexRpc | undefined
    try {
      rpc = await this.open(account)
      const res = await rpc.request<{ account?: Obj | null }>('account/read', { refreshToken: false })
      const a = res.account
      if (!a) return { loggedIn: false }
      const plan = 'planType' in a ? planFromSubscriptionType(a.planType) : undefined
      return {
        loggedIn: true,
        email: a.type === 'chatgpt' && typeof a.email === 'string' ? a.email : undefined,
        ...(plan !== undefined ? { plan } : {})
      }
    } catch {
      return undefined // 일시 오류면 기존 상태 유지
    } finally {
      rpc?.close()
    }
  }

  /**
   * model/list로 쓸 수 있는 모델과 모델별 추론 강도를 읽는다(로그인 없이도 응답한다). 활성 계정이 있으면 그 계정 폴더로,
   * 없으면 모델 조회 전용 폴더로 연다. 실패하면 빈 목록.
   */
  async listModels(): Promise<CodexModelInfo[]> {
    const home = this.active()?.configDir ?? path.join(this.accountsRoot, '_models')
    let rpc: CodexRpc | undefined
    try {
      rpc = await this.open({ configDir: home })
      const out: CodexModelInfo[] = []
      let cursor: string | null = null
      do {
        const res: { data?: Obj[]; nextCursor?: string | null } = await rpc.request('model/list', { limit: 100, ...(cursor ? { cursor } : {}) })
        for (const m of res.data ?? []) {
          if (m.hidden === true || typeof m.id !== 'string') continue
          const efforts = (Array.isArray(m.supportedReasoningEfforts) ? m.supportedReasoningEfforts : []).map((e) => String((e as Obj).reasoningEffort ?? '')).filter(Boolean)
          const name = typeof m.displayName === 'string' ? m.displayName : m.id
          out.push({ id: m.id, name: codexModelName(name) ?? name, efforts, defaultEffort: typeof m.defaultReasoningEffort === 'string' ? m.defaultReasoningEffort : (efforts[0] ?? ''), isDefault: m.isDefault === true })
        }
        cursor = res.nextCursor ?? null
      } while (cursor)
      return out
    } catch (e) {
      console.error('Codex 모델 목록 조회 실패', (e as Error).message)
      return []
    } finally {
      rpc?.close()
    }
  }

  /** account/rateLimits/read로 전 한도 버킷의 사용량을 조회한다(모델 호출 없음). 실패하면 기존 값을 유지하고 실패 시각을 남긴다. */
  override async fetchUsage(id: string): Promise<void> {
    const account = this.get(id)
    if (!account?.loggedIn) return
    const since = this.usageSuccesses
    let rpc: CodexRpc | undefined
    try {
      rpc = await this.open(account)
      const res = await rpc.request<Parameters<typeof usageFromCodexRead>[0]>('account/rateLimits/read')
      const usage = usageFromCodexRead(res, Date.now())
      if (usage && this.get(id)) this.setUsage(id, usage, true)
      this.noteUsageResult(id, !!usage, since)
    } catch (e) {
      console.error('Codex 사용량 조회 실패', (e as Error).message)
      this.noteUsageResult(id, false, since)
    } finally {
      rpc?.close()
    }
  }
}
