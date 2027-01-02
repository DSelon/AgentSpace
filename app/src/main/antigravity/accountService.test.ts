import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { ChildProcess } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { AGY_MISSING_MESSAGE } from './agyPath'
import { AntigravityAccountService, type AgyRunResult } from './accountService'
import { FakeAcpServer } from '../testing/fakeAcp'

const USAGE = JSON.stringify({ command: { data: { groups: [{ name: 'Gemini Models', buckets: [{ id: 'gemini-weekly', window: 'weekly', remaining_fraction: 0.4, reset_time: '2099-01-01T00:00:00Z' }] }] } } })

function setup(run: (args: string[], env: NodeJS.ProcessEnv) => AgyRunResult | Promise<AgyRunResult>, extra: Partial<ConstructorParameters<typeof AntigravityAccountService>[2]> = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'as-agy-'))
  const store = { data: { accounts: [], antigravityAccounts: [] as any[], activeAntigravityAccountId: undefined as string | undefined } as Record<string, any>, save: () => undefined }
  const calls: { args: string[]; env: NodeJS.ProcessEnv }[] = []
  const logins: NodeJS.ProcessEnv[] = []
  const svc = new AntigravityAccountService(store as never, root, {
    run: async (args, env) => {
      calls.push({ args, env })
      return run(args, env)
    },
    launchLogin: (env) => {
      logins.push(env)
      const child = new EventEmitter() as ChildProcess
      ;(child as unknown as { kill: () => boolean }).kill = () => true
      setTimeout(() => child.emit('exit', 0), 5)
      return child
    },
    realHome: path.join(root, 'realhome'),
    ...extra
  })
  return { root, store, svc, calls, logins }
}
const ok = (stdout = ''): AgyRunResult => ({ code: 0, stdout, stderr: '' })

describe('AntigravityAccountService 환경', () => {
  it('USERPROFILE=계정 폴더, HOME=실제 홈, APPDATA는 실제 값이고 API 키 변수는 제거한다. 토큰은 계정 폴더의 파일에 둔다', () => {
    process.env['GEMINI_API_KEY'] = 'secret'
    const { svc, root } = setup(() => ok())
    const env = svc.envFor({ configDir: '/acct/a' })
    expect(env['USERPROFILE']).toBe('/acct/a')
    expect(env['HOME']).toBe(path.join(root, 'realhome'))
    expect(env['npm_config_userconfig']).toBe(path.join(root, 'realhome', '.npmrc'))
    expect(env['APPDATA']).toBe(process.env['APPDATA'])
    expect(env['LOCALAPPDATA']).toBe(process.env['LOCALAPPDATA'])
    expect(env['GEMINI_API_KEY']).toBeUndefined()
    expect(env['AGY_CLI_FORCE_FILE_TOKEN_STORAGE']).toBe('true')
    delete process.env['GEMINI_API_KEY']
  })

  it('로그인·상태·사용량·모델·ACP 세션 모두 파일 토큰 저장을 켠다(빠지면 모든 계정이 자격 증명 관리자 한 항목을 공유한다)', async () => {
    const servers: FakeAcpServer[] = []
    const { svc, store, calls, logins } = setup((args) => ok(args[0] === 'usage' ? USAGE : args[0] === 'models' ? 'm1\tModel 1' : 'Signed in as me@example.com (Google OAuth).'), {
      transport: (args, env) => {
        const s = new FakeAcpServer(args, env)
        servers.push(s)
        return s
      }
    })
    await svc.addByLogin(() => undefined)
    const id = store.data['activeAntigravityAccountId'] as string
    await svc.refreshStatus(id)
    await svc.fetchUsage(id)
    await svc.listModels()
    svc.connect(store.data['antigravityAccounts'][0], 'C:\\proj')
    expect(calls.map((c) => c.args[0])).toEqual(['login', 'login', 'usage', 'models'])
    const envs = [...logins, ...calls.map((c) => c.env), servers[0]!.env]
    expect(envs.map((e) => e['AGY_CLI_FORCE_FILE_TOKEN_STORAGE'])).toEqual(Array(6).fill('true'))
  })

  it('원래 HOME이 없던 환경에서도 HOME에 실제 홈을 채운다', () => {
    const saved = process.env['HOME']
    delete process.env['HOME']
    const { svc } = setup(() => ok(), { realHome: undefined })
    expect(svc.envFor({ configDir: '/acct/a' })['HOME']).toBe(os.homedir())
    if (saved !== undefined) process.env['HOME'] = saved
  })

  it('사용자 스킬만 계정 폴더에 연결하고, 계정을 제거해도 실제 스킬 폴더는 남는다', async () => {
    const { svc, root, store } = setup(() => ok())
    const config = path.join(root, 'realhome', '.gemini', 'config')
    fs.mkdirSync(path.join(config, 'skills', 'mine'), { recursive: true })
    fs.writeFileSync(path.join(config, 'skills', 'mine', 'SKILL.md'), 'skill')
    fs.writeFileSync(path.join(config, 'mcp_config.json'), '{}')
    const configDir = path.join(root, 'g1')
    fs.mkdirSync(configDir)
    store.data.antigravityAccounts = [{ id: 'g1', name: '계정 1', configDir, loggedIn: true }]
    svc.envFor({ configDir })
    const linked = path.join(configDir, '.gemini', 'config')
    expect(fs.readFileSync(path.join(linked, 'skills', 'mine', 'SKILL.md'), 'utf8')).toBe('skill')
    expect(fs.readdirSync(linked)).toEqual(['skills'])
    await svc.remove('g1')
    expect(fs.existsSync(configDir)).toBe(false)
    expect(fs.readFileSync(path.join(config, 'skills', 'mine', 'SKILL.md'), 'utf8')).toBe('skill')
  })

  it('사용량·모델 조회도 활성 계정 폴더를 USERPROFILE로 실행한다', async () => {
    const { svc, store, calls, root } = setup((args) => ok(args[0] === 'usage' ? USAGE : 'm1\tModel 1'))
    store.data.antigravityAccounts = [{ id: 'g1', name: '계정 1', configDir: path.join(root, 'g1'), loggedIn: true }]
    store.data.activeAntigravityAccountId = 'g1'
    await svc.fetchUsage('g1')
    await svc.listModels()
    expect(calls.map((c) => [c.args[0], c.env['USERPROFILE']])).toEqual([['usage', path.join(root, 'g1')], ['models', path.join(root, 'g1')]])
  })

  it('connect는 JSON-RPC 2.0 통로를 계정별 인자·작업 폴더로 연다', () => {
    const servers: FakeAcpServer[] = []
    let cwd = ''
    const { svc, root } = setup(() => ok(), { transport: (args, env, c) => { cwd = c; const s = new FakeAcpServer(args, env); servers.push(s); return s } })
    const rpc = svc.connect({ id: 'a1', name: '계정 1', configDir: path.join(root, 'a1') }, 'C:\\proj')
    void rpc.request('initialize', {}).catch(() => undefined)
    expect(cwd).toBe('C:\\proj')
    expect(servers[0].args).toEqual(['acp'])
    expect(servers[0].env['USERPROFILE']).toBe(path.join(root, 'a1')) // ACP 세션도 계정 폴더로 인증을 가른다
    expect(servers[0].env['HOME']).toBe(path.join(root, 'realhome'))
    expect(fs.existsSync(path.join(root, 'a1', '.gemini'))).toBe(true)
    return new Promise<void>((resolve) => queueMicrotask(() => { expect(servers[0].sent[0].jsonrpc).toBe('2.0'); resolve() }))
  })
})

describe('AntigravityAccountService 로그인·상태', () => {
  it('agy login 뒤 login --status(종료 코드 0)로 성공을 판정하고 이메일을 읽어 계정을 추가한다. 다른 제공자 목록은 건드리지 않는다', async () => {
    const { svc, store, logins, calls, root } = setup((args) => (args.join(' ') === 'login --status' ? ok('Signed in as me@example.com (Google OAuth).\n') : ok()))
    const error = await svc.addByLogin(() => undefined)
    expect(error).toBeUndefined()
    expect(store.data['antigravityAccounts']).toMatchObject([{ name: '계정 1', email: 'me@example.com', loggedIn: true }])
    expect(store.data['activeAntigravityAccountId']).toBe(store.data['antigravityAccounts'][0].id)
    expect(store.data['accounts']).toEqual([])
    // 로그인과 상태 조회 모두 계정 폴더를 홈으로 지정했다
    const home = logins[0]['USERPROFILE']!
    expect(path.dirname(home)).toBe(root)
    expect(calls[0].env['USERPROFILE']).toBe(home)
    expect(calls[0].args).toEqual(['login', '--status'])
  })

  it('로그인이 끝나도 상태가 로그인이 아니면 계정을 추가하지 않고 폴더를 지운다', async () => {
    const { svc, store, root } = setup((args) => (args[1] === '--status' ? { code: 1, stdout: '', stderr: "Error: not signed in; run 'agy login' to sign in" } : ok()))
    const error = await svc.addByLogin(() => undefined)
    expect(error).toBe('로그인이 완료되지 않았습니다.')
    expect(store.data['antigravityAccounts']).toEqual([])
    expect(fs.readdirSync(root)).toEqual([])
  })

  it('로그인 중 취소하면 빈 문자열(취소)로 끝나고 폴더를 지운다', async () => {
    const { svc, store, root } = setup(() => ok('Signed in as a@b.c'), {
      launchLogin: () => {
        const child = new EventEmitter() as ChildProcess
        ;(child as unknown as { kill: () => boolean }).kill = () => { setTimeout(() => child.emit('exit', null), 1); return true }
        return child
      }
    })
    const done = svc.addByLogin(() => undefined)
    await new Promise((r) => setTimeout(r, 10))
    expect(svc.adding).toBe(true)
    svc.cancelLogin()
    expect(await done).toBe('')
    expect(store.data['antigravityAccounts']).toEqual([])
    expect(fs.readdirSync(root)).toEqual([])
    expect(svc.adding).toBe(false)
  })

  it('agy 실행 자체가 실패하면(설치 필요 등) 그 사유로 끝낸다', async () => {
    const { svc, store } = setup(() => ok(), {
      launchLogin: () => {
        const child = new EventEmitter() as ChildProcess
        setTimeout(() => child.emit('error', new Error('spawn agy ENOENT')), 1)
        return child
      }
    })
    expect(await svc.addByLogin(() => undefined)).toContain('spawn agy ENOENT')
    expect(store.data['antigravityAccounts']).toEqual([])
  })

  it('refreshStatus: 로그아웃되면 loggedIn=false, 실행 실패(agy 없음)면 기존 상태를 유지한다', async () => {
    let result: AgyRunResult = ok('Signed in as me@example.com (Google OAuth).')
    const { svc, store } = setup(() => result)
    store.data['antigravityAccounts'].push({ id: 'a1', name: '계정 1', configDir: path.join(os.tmpdir(), 'agy-x'), loggedIn: true, email: 'old@x.dev' })
    await svc.refreshStatus('a1')
    expect(store.data['antigravityAccounts'][0]).toMatchObject({ loggedIn: true, email: 'me@example.com' })
    result = { code: null, stdout: '', stderr: '', error: new Error(AGY_MISSING_MESSAGE) }
    await svc.refreshStatus('a1')
    expect(store.data['antigravityAccounts'][0]).toMatchObject({ loggedIn: true, email: 'me@example.com' })
    result = { code: 1, stdout: '', stderr: 'Error: not signed in' }
    await svc.refreshStatus('a1')
    expect(store.data['antigravityAccounts'][0]).toMatchObject({ loggedIn: false })
    expect(store.data['antigravityAccounts'][0].email).toBeUndefined()
  })

  it('refreshStatus: ACP로 tier를 읽어 요금제를 저장하고, planSessionId를 재사용한다', async () => {
    const servers: FakeAcpServer[] = []
    const { svc, store, root } = setup(() => ok('Signed in as me@example.com (Google OAuth).'), {
      transport: (args, env) => {
        const s = new FakeAcpServer(args, env)
        s.handlers['session/new'] = () => ({ sessionId: 'probe-1', _meta: { antigravity: { tier: { name: 'Google AI Pro', id: 'g1-pro-tier' } } } })
        s.handlers['session/resume'] = () => ({ _meta: { antigravity: { tier: { name: 'Antigravity Starter Quota', id: 'free-tier' } } } })
        servers.push(s)
        return s
      }
    })
    const configDir = path.join(root, 'a1')
    fs.mkdirSync(configDir, { recursive: true })
    store.data['antigravityAccounts'].push({ id: 'a1', name: '계정 1', configDir, loggedIn: true })
    await svc.refreshStatus('a1')
    expect(store.data['antigravityAccounts'][0].plan).toEqual({ name: 'Pro', detail: 'Google AI Pro' })
    expect(store.data['antigravityAccounts'][0].planSessionId).toBe('probe-1')
    expect(servers[0].requests('session/new')).toHaveLength(1)
    expect(servers[0].closed).toBe(true)

    await svc.refreshStatus('a1')
    expect(store.data['antigravityAccounts'][0].plan).toEqual({ name: 'Free', detail: 'Antigravity Starter Quota' })
    expect(store.data['antigravityAccounts'][0].planSessionId).toBe('probe-1')
    expect(servers[1].requests('session/resume')).toHaveLength(1)
    expect(servers[1].requests('session/new')).toHaveLength(0)
    expect(servers[1].closed).toBe(true)
  })

  it('refreshStatus: login --status 도중 계정이 제거되면 폴더를 다시 만들지 않고 ACP를 열지 않는다', async () => {
    const servers: FakeAcpServer[] = []
    let onStatus!: () => void
    const { svc, store, root } = setup(() => {
      onStatus()
      return ok('Signed in as me@example.com (Google OAuth).')
    }, {
      transport: (args, env) => {
        const s = new FakeAcpServer(args, env)
        servers.push(s)
        return s
      }
    })
    const configDir = path.join(root, 'a1')
    fs.mkdirSync(configDir, { recursive: true })
    store.data['antigravityAccounts'].push({ id: 'a1', name: '계정 1', configDir, loggedIn: true })
    onStatus = () => svc.remove('a1')
    await svc.refreshStatus('a1')
    expect(fs.existsSync(configDir)).toBe(false)
    expect(servers).toHaveLength(0)
  })
})

describe('AntigravityAccountService 사용량·모델', () => {
  const account = (store: Record<string, any>): void => {
    store['antigravityAccounts'].push({ id: 'a1', name: '계정 1', configDir: path.join(os.tmpdir(), 'agy-y'), loggedIn: true })
    store['activeAntigravityAccountId'] = 'a1'
  }

  it('fetchUsage: usage --json을 UsageInfo로 바꿔 계정에 저장한다(이전 구간은 교체)', async () => {
    const { svc, store, calls } = setup(() => ok(USAGE))
    account(store.data)
    store.data['antigravityAccounts'][0].usage = { old: { status: 'allowed', updatedAt: 1 } }
    await svc.fetchUsage('a1')
    expect(calls.at(-1)?.args).toEqual(['usage', '--json'])
    const usage = store.data['antigravityAccounts'][0].usage
    expect(Object.keys(usage)).toEqual(['gemini-weekly'])
    expect(usage['gemini-weekly']).toMatchObject({ utilizationPercent: 60, label: '주간' })
  })

  it('fetchUsage: 실패하거나 읽을 수 없으면 기존 값을 유지한다', async () => {
    let result: AgyRunResult = { code: 1, stdout: '', stderr: 'Please sign in' }
    const { svc, store } = setup(() => result)
    account(store.data)
    const prev = { keep: { status: 'allowed', updatedAt: 1 } }
    store.data['antigravityAccounts'][0].usage = prev
    await svc.fetchUsage('a1')
    result = ok('not json')
    await svc.fetchUsage('a1')
    expect(store.data['antigravityAccounts'][0].usage).toBe(prev)
    expect(store.data['antigravityAccounts'][0].usageFailedAt).toBeGreaterThan(0)
    result = ok(USAGE)
    await svc.fetchUsage('a1')
    expect(store.data['antigravityAccounts'][0].usageFailedAt).toBeUndefined()
  })

  it('로그인되지 않은 계정은 조회하지 않는다', async () => {
    const { svc, store, calls } = setup(() => ok(USAGE))
    account(store.data)
    store.data['antigravityAccounts'][0].loggedIn = false
    await svc.fetchUsage('a1')
    expect(calls).toHaveLength(0)
  })

  it('listModels: 활성 계정으로 agy models를 조회해 파싱하고, 계정이 없거나 실패하면 빈 목록', async () => {
    const { svc, store, calls } = setup((args) => (args[0] === 'models' ? ok('Fetching available models...\ngemini-helium-high\tGemini Helium (High)\n') : ok()))
    expect(await svc.listModels()).toEqual([])
    account(store.data)
    expect(await svc.listModels()).toEqual([{ id: 'gemini-helium', name: 'Helium', efforts: ['high'], defaultEffort: 'high' }])
    expect(calls.at(-1)?.args).toEqual(['models'])
    const failing = setup(() => ({ code: 1, stdout: '', stderr: 'Please sign in' }))
    account(failing.store.data)
    expect(await failing.svc.listModels()).toEqual([])
  })
})
