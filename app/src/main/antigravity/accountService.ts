import { execFile, spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parseAgyEmail, parseAgyModels, usageFromAgy } from '../../core/antigravityUsage'
import { isObj, str, type Obj } from '../../core/guards'
import { planFromAgySessionMeta } from '../../core/plan'
import type { Account, AccountPlan, AntigravityModelInfo } from '../../shared/types'
import { AccountService, LOGIN_TIMEOUT_MESSAGE, LOGIN_TIMEOUT_MS, type AccountStatus, type PendingLogin } from '../accountService'
import { APP_VERSION } from '../appVersion'
import { CodexRpc, spawnLineTransport, type RpcTransport } from '../codex/rpc'
import type { Store } from '../store'
import { syncUserSkills } from '../userSkills'
import { AGY_MISSING_MESSAGE, agyEnv, resolveAgy } from './agyPath'

/** 구독(Google) 로그인이 API 키 환경변수에 가려지지 않도록 agy 실행 환경에서 제거할 변수 */
const AUTH_ENV_VARS = ['GEMINI_API_KEY', 'GOOGLE_API_KEY']
/**
 * agy는 토큰을 기본으로 Windows 자격 증명 관리자 한 항목(gemini:antigravity-unified)에 저장해 모든 계정 폴더가 함께 쓴다.
 * 이 변수가 있으면 <USERPROFILE>/.gemini/antigravity-cli/antigravity-oauth-token 파일만 쓴다(agy 1.6.3·1.6.4로 확인, 공식 도움말에 없는 변수).
 */
const FILE_TOKEN_ENV = { AGY_CLI_FORCE_FILE_TOKEN_STORAGE: 'true' }
const CMD_TIMEOUT_MS = 30_000
const PLAN_TIMEOUT_MS = 15_000

export interface AgyRunResult {
  code: number | null
  stdout: string
  stderr: string
  /** 실행 자체를 못 했다(agy 없음, 시간 초과 등) */
  error?: Error
}

export interface AgyOptions {
  /** agy 명령을 실행하고 끝날 때까지 기다린다(테스트는 가짜). 기본은 실제 agy */
  run?(args: string[], env: NodeJS.ProcessEnv): Promise<AgyRunResult>
  /** 브라우저 로그인(`agy login`)을 시작한다(테스트는 가짜) */
  launchLogin?(env: NodeJS.ProcessEnv): ChildProcess
  /** ACP 서버 통로를 연다(테스트는 가짜) */
  transport?(args: string[], env: NodeJS.ProcessEnv, cwd: string): RpcTransport
  /** 사용자의 실제 홈(세션이 도구를 실행할 때 쓴다). 테스트에서 바꾼다 */
  realHome?: string
  /** agy 실행 파일 위치(없으면 undefined = 설치 필요). 기본은 동봉본 → PATH → 공식 설치 위치 */
  resolve?(): string | undefined
}

/** agy가 없을 때의 통로: 열리자마자 '설치 필요' 오류로 닫힌다(대기 중인 요청이 이 오류로 실패한다) */
function missingTransport(): RpcTransport {
  return {
    send: () => undefined,
    onLine: () => undefined,
    onClose: (cb) => void queueMicrotask(() => cb(new Error(AGY_MISSING_MESSAGE))),
    kill: () => undefined
  }
}

function defaultRun(exe: string | undefined, args: string[], env: NodeJS.ProcessEnv): Promise<AgyRunResult> {
  return new Promise((resolve) => {
    if (!exe) return resolve({ code: null, stdout: '', stderr: '', error: new Error(AGY_MISSING_MESSAGE) })
    execFile(exe, args, { env, windowsHide: true, timeout: CMD_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024 }, (error, stdout, stderr) => {
      const code = error ? (typeof (error as { code?: unknown }).code === 'number' ? ((error as { code: number }).code) : null) : 0
      const failed = error && typeof (error as { code?: unknown }).code !== 'number' ? error : undefined
      resolve({ code, stdout: String(stdout), stderr: String(stderr), ...(failed ? { error: failed } : {}) })
    })
  })
}

/**
 * Antigravity 계정. 로그인·상태·사용량·모델 조회와 ACP 세션 모두 envFor로 실행한다: 계정마다 둔 폴더를 USERPROFILE로 지정하고(데이터는
 * <폴더>/.gemini/antigravity-cli) 토큰도 그 폴더의 파일에 두게 해야 계정이 분리된다. USERPROFILE만 바꾸면 토큰은 공유된다(FILE_TOKEN_ENV).
 * agy가 실행하는 도구가 가짜 홈을 보지 않도록 HOME은 실제 홈으로 두고(Git for Windows는 HOME을 우선한다), USERPROFILE로 홈을 찾는 npm은 사용자 설정(.npmrc)을 직접 가리킨다.
 * 앱은 인증 정보를 읽거나 저장하지 않는다.
 */
export class AntigravityAccountService extends AccountService {
  private realHome: string

  constructor(
    store: Store,
    accountsRoot: string,
    private agy: AgyOptions = {},
    userHome?: string
  ) {
    super(store, accountsRoot, 'antigravity', userHome)
    this.realHome = agy.realHome ?? os.homedir()
  }

  /**
   * 계정 전용 환경변수. USERPROFILE=계정 폴더와 파일 토큰 저장이 계정을 가른다. HOME은 실제 홈(원래 없었어도 채운다), APPDATA·LOCALAPPDATA는 실제 값을 유지한다.
   * npm_config_userconfig: npm이 USERPROFILE 기준으로 .npmrc를 찾아 사용자 설정을 잃지 않게 실제 홈의 .npmrc를 가리킨다(이미 지정돼 있으면 그대로).
   */
  override envFor(account: Pick<Account, 'configDir'>): Record<string, string | undefined> {
    this.linkSkills(account.configDir)
    const env: Record<string, string | undefined> = { ...process.env, ...FILE_TOKEN_ENV, USERPROFILE: account.configDir, HOME: this.realHome }
    env['npm_config_userconfig'] ??= path.join(this.realHome, '.npmrc')
    for (const key of AUTH_ENV_VARS) delete env[key]
    return agyEnv(this.exe(), env)
  }

  /** 사용자의 전역 스킬(~/.gemini/config/skills)만 계정 폴더에 연결한다. 인증·MCP·플러그인 파일은 연결하지 않는다. 로그인 전 폴더는 만들지 않는다 */
  private linkSkills(configDir: string): void {
    if (!fs.existsSync(configDir)) return
    const rel = path.join('.gemini', 'config', 'skills')
    syncUserSkills(path.join(this.userHome ?? this.realHome, rel), path.join(configDir, rel))
  }

  /** 계정 폴더로 ACP 서버를 연다(에이전트 세션이 쓴다) */
  connect(account: Account, cwd: string, extraArgs: string[] = []): CodexRpc {
    fs.mkdirSync(path.join(account.configDir, '.gemini'), { recursive: true })
    const args = ['acp', ...extraArgs]
    const env = this.envFor(account) as NodeJS.ProcessEnv
    const exe = this.exe()
    const transport = this.agy.transport ? this.agy.transport(args, env, cwd) : exe ? spawnLineTransport(exe, args, env, cwd, 'agy') : missingTransport()
    return new CodexRpc(transport, { jsonrpc: true, label: 'Antigravity' })
  }

  private exe(): string | undefined {
    return this.agy.resolve ? this.agy.resolve() : resolveAgy()
  }

  private run(account: Pick<Account, 'configDir'>, args: string[]): Promise<AgyRunResult> {
    fs.mkdirSync(account.configDir, { recursive: true })
    const env = this.envFor(account) as NodeJS.ProcessEnv
    return this.agy.run ? this.agy.run(args, env) : defaultRun(this.exe(), args, env)
  }

  protected override runLogin(candidate: Account, pending: PendingLogin): Promise<string | undefined> {
    return new Promise((resolve) => {
      if (!this.agy.launchLogin && !this.exe()) return resolve(AGY_MISSING_MESSAGE)
      fs.mkdirSync(candidate.configDir, { recursive: true })
      const env = this.envFor(candidate) as NodeJS.ProcessEnv
      const timer = setTimeout(() => {
        pending.child?.kill()
        resolve(LOGIN_TIMEOUT_MESSAGE)
      }, LOGIN_TIMEOUT_MS)
      timer.unref?.()
      const child = this.agy.launchLogin ? this.agy.launchLogin(env) : spawn(this.exe()!, ['login'], { env, windowsHide: true, stdio: 'ignore' })
      pending.child = child
      child.once('error', (e) => {
        clearTimeout(timer)
        resolve(`agy를 실행할 수 없습니다: ${e.message}`)
      })
      child.once('exit', () => {
        clearTimeout(timer)
        resolve(undefined) // 성공 여부는 호출한 쪽이 상태 조회로 판정한다
      })
    })
  }

  /** `agy login --status`: 종료 코드 0이면 로그인, 출력에서 표시용 이메일만 읽는다. 로그인 상태면 ACP로 요금제도 조회한다(실패해도 로그인 판정에 영향 없음) */
  protected override async queryStatus(account: Account): Promise<AccountStatus | undefined> {
    const r = await this.run(account, ['login', '--status'])
    if (r.error || r.code === null) return undefined
    if (r.code !== 0) return { loggedIn: false }
    const email = parseAgyEmail(r.stdout)
    const { plan, planSessionId } = await this.queryPlan(account)
    return {
      loggedIn: true,
      email,
      ...(plan !== undefined ? { plan } : {}),
      ...(planSessionId !== undefined ? { planSessionId } : {})
    }
  }

  /**
   * ACP 세션을 잠시 열어 `_meta.antigravity.tier`에서 요금제를 읽는다.
   * 저장된 planSessionId가 있으면 `session/resume`을 먼저 시도하고, 없거나 실패하면 `session/new`로 하나 만들어 재사용한다.
   * 실패·시간 초과면 빈 객체를 돌려 기존 plan을 유지한다.
   */
  private async queryPlan(account: Account): Promise<{ plan?: AccountPlan; planSessionId?: string }> {
    if (!fs.existsSync(account.configDir)) return {}
    let rpc: CodexRpc | undefined
    let timer: NodeJS.Timeout | undefined
    try {
      fs.mkdirSync(this.accountsRoot, { recursive: true })
      rpc = this.connect(account, this.accountsRoot)
      const client = rpc
      const task = async (): Promise<{ plan?: AccountPlan; planSessionId?: string }> => {
        await client.request('initialize', {
          protocolVersion: 1,
          clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
          clientInfo: { name: 'agentspace', title: 'AgentSpace', version: APP_VERSION }
        })
        const base = { cwd: this.accountsRoot, mcpServers: [] }
        let res: Obj | undefined
        let sessionId = account.planSessionId
        if (sessionId) {
          try {
            res = (await client.request<Obj | null>('session/resume', { sessionId, ...base })) ?? undefined
          } catch {
            res = undefined
          }
        }
        if (!res) {
          res = await client.request<Obj>('session/new', base)
          sessionId = isObj(res) ? str(res.sessionId) || undefined : undefined
        }
        const plan = planFromAgySessionMeta(res)
        return { ...(plan ? { plan } : {}), ...(sessionId ? { planSessionId: sessionId } : {}) }
      }
      return await Promise.race([
        task(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('시간 초과')), PLAN_TIMEOUT_MS)
          timer.unref?.()
        })
      ])
    } catch {
      return {}
    } finally {
      clearTimeout(timer)
      rpc?.close()
    }
  }

  /** `agy models`로 쓸 수 있는 모델을 읽는다(로그인이 필요하다). 활성 계정으로 조회하고, 없거나 실패하면 빈 목록 */
  async listModels(): Promise<AntigravityModelInfo[]> {
    const account = this.active()
    if (!account?.loggedIn) return []
    const r = await this.run(account, ['models'])
    if (r.error || r.code !== 0) return []
    return parseAgyModels(r.stdout)
  }

  /** `agy usage --json`으로 사용량을 조회한다(모델 호출 없음). 실패하면 기존 값을 유지하고 실패 시각을 남긴다 */
  override async fetchUsage(id: string): Promise<void> {
    const account = this.get(id)
    if (!account?.loggedIn) return
    const since = this.usageSuccesses
    const r = await this.run(account, ['usage', '--json'])
    if (r.error || r.code !== 0) {
      if (r.error) console.error('Antigravity 사용량 조회 실패', r.error.message)
      this.noteUsageResult(id, false, since)
      return
    }
    const usage = usageFromAgy(r.stdout, Date.now())
    if (usage && this.get(id)) this.setUsage(id, usage, true)
    this.noteUsageResult(id, !!usage, since)
  }
}
