import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// claude 실행을 가짜로 대체: login은 우리가 종료 시점을 제어하고, status는 loggedIn 값을 돌려준다.
const fake = vi.hoisted(() => ({ children: [] as (EventEmitter & { kill: () => void })[], loggedIn: false, statusExtra: {} as Record<string, unknown>, spawnError: undefined as Error | undefined }))
vi.mock('node:child_process', () => ({
  spawn: () => {
    const child = Object.assign(new EventEmitter(), { kill: () => child.emit('exit', 1) })
    fake.children.push(child)
    if (fake.spawnError) queueMicrotask(() => child.emit('error', fake.spawnError))
    return child
  },
  execFile: (_f: string, _a: string[], _o: unknown, cb: (e: Error | null, out: string) => void) =>
    cb(null, JSON.stringify(fake.loggedIn ? { authMethod: 'claude.ai', email: 'a@b.c', ...fake.statusExtra } : { authMethod: 'none' }))
}))

const { ClaudeAccountService } = await import('./claude/accountService')

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'as-acc-'))
  const store = { data: { accounts: [] as { id: string; name: string; configDir: string }[], activeAccountId: undefined as string | undefined }, save: () => undefined }
  const service = new ClaudeAccountService(store as never, root)
  return { root, store, service }
}
const finishLogin = async (): Promise<void> => {
  await vi.waitFor(() => expect(fake.children.length).toBeGreaterThan(0))
  fake.children.at(-1)!.emit('exit', 0)
}

describe('AccountService.addByLogin', () => {
  beforeEach(() => {
    fake.children.length = 0
    fake.spawnError = undefined
    fake.statusExtra = {}
  })

  it('로그인 성공 시에만 목록에 추가하고 첫 계정을 활성화', async () => {
    const { root, store, service } = setup()
    fake.loggedIn = true
    const p = service.addByLogin(() => undefined)
    expect(service.adding).toBe(true)
    expect(store.data.accounts).toHaveLength(0) // 로그인 중에는 목록에 없음
    await finishLogin()
    expect(await p).toBeUndefined()
    expect(store.data.accounts).toMatchObject([{ name: '계정 1', email: 'a@b.c' }])
    expect(store.data.activeAccountId).toBe(store.data.accounts[0].id)
    expect(fs.readdirSync(root)).toHaveLength(1)
    expect(service.adding).toBe(false)
  })

  it('로그인 미완료(status가 로그아웃)면 목록·폴더 모두 정리', async () => {
    const { root, store, service } = setup()
    fake.loggedIn = false
    const p = service.addByLogin(() => undefined)
    await finishLogin()
    expect(await p).toMatch(/완료되지 않았습니다/)
    expect(store.data.accounts).toHaveLength(0)
    expect(fs.readdirSync(root)).toHaveLength(0)
  })

  it('취소하면 빈 문자열을 돌려주고 정리', async () => {
    const { root, store, service } = setup()
    fake.loggedIn = true // 취소가 우선
    const p = service.addByLogin(() => undefined)
    await vi.waitFor(() => expect(fake.children.length).toBe(1))
    service.cancelLogin()
    expect(await p).toBe('')
    expect(store.data.accounts).toHaveLength(0)
    expect(fs.readdirSync(root)).toHaveLength(0)
  })

  it('실행 실패면 사유를 돌려주고 정리', async () => {
    const { root, store, service } = setup()
    fake.spawnError = new Error('ENOENT')
    expect(await service.addByLogin(() => undefined)).toMatch(/ENOENT/)
    expect(store.data.accounts).toHaveLength(0)
    expect(fs.readdirSync(root)).toHaveLength(0)
  })
})

describe('AccountService.clearExpired', () => {
  it('한도 초기화 때 한도만 해제하고 사용량은 지우지 않는다(새 값은 재조회로 받는다)', () => {
    const { store, service } = setup()
    const usage = { five_hour: { status: 'rejected' as const, resetsAt: 100, utilizationPercent: 100, updatedAt: 1 } }
    const account = { id: 'a', name: 'a', configDir: 'a', limitedUntil: 100 as number | undefined, usage }
    store.data.accounts = [account]
    const seen: string[] = []
    expect(service.clearExpired(200, (a) => seen.push(a.id)).map((a) => a.id)).toEqual(['a'])
    expect(seen).toEqual(['a'])
    expect(account.limitedUntil).toBeUndefined()
    expect(account.usage).toBe(usage)
  })
})

describe('ClaudeAccountService.refreshStatus 요금제', () => {
  it('subscriptionType을 요금제로 저장하고 null·unknown이면 지우며, 필드가 없으면 유지한다', async () => {
    const { store, service } = setup()
    const account: { id: string; name: string; configDir: string; loggedIn?: boolean; plan?: { name: string } } = { id: 'a', name: '계정 1', configDir: 'a', loggedIn: true }
    store.data.accounts = [account]
    fake.loggedIn = true

    fake.statusExtra = { subscriptionType: 'max' }
    await service.refreshStatus('a')
    expect(account.plan).toEqual({ name: 'Max' })

    fake.statusExtra = {}
    await service.refreshStatus('a')
    expect(account.plan).toEqual({ name: 'Max' })

    fake.statusExtra = { subscriptionType: null }
    await service.refreshStatus('a')
    expect(account.plan).toBeUndefined()

    fake.statusExtra = { subscriptionType: 'pro' }
    await service.refreshStatus('a')
    expect(account.plan).toEqual({ name: 'Pro' })

    fake.statusExtra = { subscriptionType: 'unknown' }
    await service.refreshStatus('a')
    expect(account.plan).toBeUndefined()
  })
})

describe('AccountService.reorder', () => {
  it('주어진 순서로 바꾸고 빠진 계정은 뒤에 둔다', () => {
    const { store, service } = setup()
    store.data.accounts = ['a', 'b', 'c'].map((id) => ({ id, name: id, configDir: id }))
    service.reorder(['c', 'a'])
    expect(store.data.accounts.map((a) => a.id)).toEqual(['c', 'a', 'b'])
  })
})
