import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { ClaudeAccountService } from '../claude/accountService'
import { FakeCodexServer } from '../testing/fakeCodex'
import { CodexAccountService } from './accountService'
import { CodexRpc } from './rpc'

function setup(serverInit?: (s: FakeCodexServer) => void) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'as-codex-'))
  const store = {
    data: { accounts: [] as { id: string; name: string; configDir: string }[], activeAccountId: undefined as string | undefined } as Record<string, any>,
    save: () => undefined
  }
  const servers: FakeCodexServer[] = []
  const openUrl = vi.fn()
  const svc = new CodexAccountService(store as never, root, {
    openUrl,
    connect: (env) => {
      const s = new FakeCodexServer(env)
      serverInit?.(s)
      servers.push(s)
      return new CodexRpc(s)
    }
  })
  return { root, store, svc, servers, openUrl }
}

describe('CodexAccountService', () => {
  it('계정마다 CODEX_HOME이 다른 폴더이고 API 키 변수는 제거한다', () => {
    process.env['OPENAI_API_KEY'] = 'secret'
    const { svc } = setup()
    const env = svc.envFor({ id: 'a', name: 'a', configDir: 'C:\\x\\a' })
    expect(env['CODEX_HOME']).toBe('C:\\x\\a')
    expect(env['OPENAI_API_KEY']).toBeUndefined()
    delete process.env['OPENAI_API_KEY']
  })

  it('브라우저 로그인: authUrl을 열고 완료 알림이 오면 계정을 추가한다(이메일은 account/read)', async () => {
    const { svc, store, servers, openUrl, root } = setup((s) => {
      s.handlers['account/login/start'] = () => {
        queueMicrotask(() => setTimeout(() => s.notify('account/login/completed', { loginId: 'L1', success: true, error: null }), 5))
        return { type: 'chatgpt', loginId: 'L1', authUrl: 'https://auth.example/login' }
      }
    })
    const error = await svc.addByLogin(() => undefined)
    expect(error).toBeUndefined()
    expect(openUrl).toHaveBeenCalledWith('https://auth.example/login')
    expect(store.data['codexAccounts']).toMatchObject([{ name: '계정 1', email: 'c@x.dev', loggedIn: true }])
    expect(store.data['activeCodexAccountId']).toBe(store.data['codexAccounts'][0].id)
    // Claude 쪽 목록은 건드리지 않는다
    expect(store.data['accounts']).toEqual([])
    expect(store.data['activeAccountId']).toBeUndefined()
    // 로그인은 계정 폴더(CODEX_HOME)에서 실행됐다
    const home = servers[0].env['CODEX_HOME']!
    expect(path.dirname(home)).toBe(root)
    expect(servers.every((s) => s.closed)).toBe(true)
  })

  it('로그인 실패(completed success=false)면 목록에 남기지 않고 폴더도 지운다', async () => {
    const { svc, store, root } = setup((s) => {
      s.handlers['account/login/start'] = () => {
        setTimeout(() => s.notify('account/login/completed', { loginId: 'L1', success: false, error: '거부됨' }), 5)
        return { type: 'chatgpt', loginId: 'L1', authUrl: 'https://a' }
      }
    })
    expect(await svc.addByLogin(() => undefined)).toBe('거부됨')
    expect(store.data['codexAccounts'] ?? []).toEqual([])
    expect(fs.readdirSync(root)).toHaveLength(0)
  })

  it('로그인 취소: 빈 문자열을 돌려주고 로그인 취소를 요청한다', async () => {
    const { svc, servers, store } = setup((s) => {
      s.handlers['account/login/start'] = () => ({ type: 'chatgpt', loginId: 'L1', authUrl: 'https://a' })
    })
    const p = svc.addByLogin(() => undefined)
    await vi.waitFor(() => expect(servers[0]?.requests('account/login/start')).toHaveLength(1))
    await new Promise((r) => setTimeout(r, 5))
    svc.cancelLogin()
    expect(await p).toBe('')
    expect(servers[0].requests('account/login/cancel')[0].params).toEqual({ loginId: 'L1' })
    expect(store.data['codexAccounts'] ?? []).toEqual([])
  })

  it('사용량 조회는 windowDurationMins로 5시간/주간을 나눠 저장한다', async () => {
    const { svc, store } = setup((s) => {
      s.handlers['account/rateLimits/read'] = () => ({ rateLimits: { primary: { usedPercent: 37, windowDurationMins: 10080, resetsAt: 2_000_000_000 }, secondary: { usedPercent: 12, windowDurationMins: 300, resetsAt: 1_900_000_000 } } })
    })
    store.data['codexAccounts'] = [{ id: 'c1', name: '계정 1', configDir: path.join(os.tmpdir(), 'zz'), loggedIn: true }]
    await svc.fetchUsage('c1')
    const usage = store.data['codexAccounts'][0].usage
    expect(usage.seven_day).toMatchObject({ utilizationPercent: 37, resetsAt: 2_000_000_000_000 })
    expect(usage.five_hour).toMatchObject({ utilizationPercent: 12, resetsAt: 1_900_000_000_000 })
  })

  it('사용량 조회가 실패하면 값은 두고 실패 시각을 남기며, 성공하면 지운다', async () => {
    let fail = true
    const { svc, store } = setup((s) => {
      s.handlers['account/rateLimits/read'] = () => {
        if (fail) throw new Error('offline')
        return { rateLimits: { primary: { usedPercent: 1, windowDurationMins: 300, resetsAt: 2_000_000_000 } } }
      }
    })
    const prev = { five_hour: { status: 'allowed', updatedAt: 1 } }
    store.data['codexAccounts'] = [{ id: 'c1', name: '계정 1', configDir: path.join(os.tmpdir(), 'zz'), loggedIn: true, usage: prev }]
    await svc.fetchUsage('c1')
    expect(store.data['codexAccounts'][0].usage).toBe(prev)
    expect(store.data['codexAccounts'][0].usageFailedAt).toBeGreaterThan(1)
    fail = false
    await svc.fetchUsage('c1')
    expect(store.data['codexAccounts'][0].usageFailedAt).toBeUndefined()
  })

  it('상태 새로고침: 로그아웃 상태면 loggedIn=false, 요금제와 이메일을 지운다', async () => {
    const { svc, store } = setup((s) => {
      s.handlers['account/read'] = () => ({ account: null, userId: null, requiresOpenaiAuth: true })
    })
    store.data['codexAccounts'] = [{ id: 'c1', name: '계정 1', configDir: path.join(os.tmpdir(), 'zz'), loggedIn: true, email: 'old@x', plan: { name: 'Plus' } }]
    await svc.refreshStatus('c1')
    expect(store.data['codexAccounts'][0]).toMatchObject({ loggedIn: false, email: undefined, plan: undefined })
  })

  it('상태 새로고침: account.planType을 요금제로 저장하고 null·unknown이면 지우며, 필드가 없으면 유지한다', async () => {
    let account: Record<string, unknown> = { type: 'chatgpt', email: 'c@x.dev', planType: 'free' }
    const { svc, store } = setup((s) => {
      s.handlers['account/read'] = () => ({ account })
    })
    store.data['codexAccounts'] = [{ id: 'c1', name: '계정 1', configDir: path.join(os.tmpdir(), 'zz'), loggedIn: true }]
    await svc.refreshStatus('c1')
    expect(store.data['codexAccounts'][0].plan).toEqual({ name: 'Free' })
    account = { type: 'chatgpt', email: 'c@x.dev' }
    await svc.refreshStatus('c1')
    expect(store.data['codexAccounts'][0].plan).toEqual({ name: 'Free' })
    account = { type: 'chatgpt', email: 'c@x.dev', planType: null }
    await svc.refreshStatus('c1')
    expect(store.data['codexAccounts'][0].plan).toBeUndefined()
    account = { type: 'chatgpt', email: 'c@x.dev', planType: 'plus' }
    await svc.refreshStatus('c1')
    expect(store.data['codexAccounts'][0].plan).toEqual({ name: 'Plus' })
    account = { type: 'chatgpt', email: 'c@x.dev', planType: 'unknown' }
    await svc.refreshStatus('c1')
    expect(store.data['codexAccounts'][0].plan).toBeUndefined()
  })

  it('모델 목록: 숨김 모델을 빼고 모델별 추론 강도와 기본값을 읽는다', async () => {
    const { svc } = setup((s) => {
      s.handlers['model/list'] = () => ({
        data: [
          { id: 'm1', displayName: 'M1', hidden: false, isDefault: true, defaultReasoningEffort: 'medium', supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'medium' }] },
          { id: 'hid', displayName: 'Hidden', hidden: true, isDefault: false, defaultReasoningEffort: 'low', supportedReasoningEfforts: [] }
        ],
        nextCursor: null
      })
    })
    expect(await svc.listModels()).toEqual([{ id: 'm1', name: 'M1', efforts: ['low', 'medium'], defaultEffort: 'medium', isDefault: true }])
  })
})

describe('Claude/Codex 계정 분리', () => {
  it('같은 저장소에서 두 서비스의 목록·활성 계정·순서·삭제가 서로 영향을 주지 않는다', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'as-sep-'))
    const store = { data: { accounts: [], codexAccounts: [] } as Record<string, any>, save: () => undefined }
    const claude = new ClaudeAccountService(store as never, path.join(root, 'claude'))
    const codex = new CodexAccountService(store as never, path.join(root, 'codex'), { openUrl: () => undefined })
    store.data['accounts'].push({ id: 'c1', name: 'C1', configDir: path.join(root, 'claude', 'c1') }, { id: 'c2', name: 'C2', configDir: path.join(root, 'claude', 'c2') })
    store.data['codexAccounts'].push({ id: 'x1', name: 'X1', configDir: path.join(root, 'codex', 'x1') }, { id: 'x2', name: 'X2', configDir: path.join(root, 'codex', 'x2') })
    claude.setActive('c2')
    codex.setActive('x1')
    expect(claude.active()?.id).toBe('c2')
    expect(codex.active()?.id).toBe('x1')
    expect(() => claude.setActive('x1')).toThrow()
    codex.reorder(['x2', 'x1'])
    expect(store.data['codexAccounts'].map((a: { id: string }) => a.id)).toEqual(['x2', 'x1'])
    expect(store.data['accounts'].map((a: { id: string }) => a.id)).toEqual(['c1', 'c2'])
    // 한도 상태도 따로
    codex.markLimited('x1', Date.now() + 60_000, Date.now())
    expect(store.data['codexAccounts'].find((a: { id: string }) => a.id === 'x1').limitedUntil).toBeGreaterThan(Date.now())
    expect(store.data['accounts'].some((a: { limitedUntil?: number }) => a.limitedUntil !== undefined)).toBe(false)
    codex.remove('x1')
    expect(codex.active()?.id).toBe('x2')
    expect(claude.active()?.id).toBe('c2')
  })
})
