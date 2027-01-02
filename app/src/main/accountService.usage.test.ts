import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { isUnconfirmed } from '../core/limits'
import type { Account } from '../shared/types'
import type { Store } from './store'

const answer: { report: () => Promise<unknown> } = { report: async () => ({}) }
vi.mock('@anthropic-ai/claude-agent-sdk', () => ({
  query: () => ({ usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: () => answer.report(), close: () => undefined })
}))
vi.mock('./claude/claudePath', () => ({ resolveClaudePath: () => 'claude' }))
const { ClaudeAccountService } = await import('./claude/accountService')

// claude 2.1.355의 응답 모양: 서버가 답하면 limits가 있고, 조회에 실패해 이전 값으로 답하면 limits·model_scoped가 없다
const win = (utilization: number, resets_at = '2099-01-01T00:00:00Z') => ({ utilization, resets_at })
const reply = (rate_limits: object | null) => async () => ({ subscription_type: 'pro', rate_limits_available: true, rate_limits })
const server = (utilization: number) => reply({ five_hour: win(utilization), limits: [] })
const snapshot = (utilization: number, resets_at?: string) => reply({ five_hour: win(utilization, resets_at) })

function setup(extra: Partial<Account> = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-'))
  const account: Account = { id: 'a', name: '계정 1', configDir: path.join(root, 'a'), loggedIn: true, ...extra }
  const svc = new ClaudeAccountService({ data: { accounts: [account] }, save: () => undefined } as unknown as Store, root, root)
  return { account, fetch: () => svc.fetchUsage('a') }
}

describe('AccountService.fetchUsage: 조회 실패와 구독 사용 불가', () => {
  it('모델 행이 가려진 정상 응답은 값을 갱신하고 실패·만료를 푼다', async () => {
    const { account, fetch } = setup({ subscriptionBlockedAt: Date.now() - 61_000, usageFailedAt: 5 })
    account.usage = { five_hour: { status: 'allowed', utilizationPercent: 38, updatedAt: 1 } }
    answer.report = server(77)
    await fetch()
    expect(account.usage.five_hour.utilizationPercent).toBe(77)
    expect([account.usageFailedAt, account.subscriptionBlockedAt]).toEqual([undefined, undefined])
  })

  it('이전 값으로 답한 응답은 실패: 값을 반영하지 않아 지난 구간은 미확인으로 남는다', async () => {
    const { account, fetch } = setup({ subscriptionBlockedAt: 5 })
    const past = { status: 'allowed' as const, utilizationPercent: 91, resetsAt: Date.now() - 1000, updatedAt: 1 }
    account.usage = { five_hour: past }
    answer.report = snapshot(38, '2000-01-01T00:00:00Z')
    await fetch()
    expect(account.usage.five_hour).toBe(past)
    expect(isUnconfirmed(past, account.usageFailedAt)).toBe(true)
    expect(account.subscriptionBlockedAt).toBe(5)
  })

  it('null과 예외도 실패다', async () => {
    const { account, fetch } = setup({ subscriptionBlockedAt: 5 })
    for (const report of [reply(null), () => Promise.reject(new Error('offline'))]) {
      delete account.usageFailedAt
      answer.report = report
      await fetch()
      expect(account.usageFailedAt).toBeGreaterThan(0)
    }
    expect(account.subscriptionBlockedAt).toBe(5)
  })

  it('만료를 기록한 지 60초 안의 응답(서버에 다시 묻지 않은 값)은 만료를 풀지 않는다', async () => {
    const at = Date.now()
    const { account, fetch } = setup({ subscriptionBlockedAt: at })
    answer.report = reply({ five_hour: win(38), model_scoped: [] })
    await fetch()
    expect(account.subscriptionBlockedAt).toBe(at)
    expect(account.usageFailedAt).toBeUndefined()
  })

  it('늦게 끝난 실패는 그 사이의 성공을 덮지 않는다', async () => {
    const { account, fetch } = setup()
    let reject!: (e: Error) => void
    answer.report = () => new Promise((_, r) => (reject = r))
    const slow = fetch()
    const rejectSlow = reject
    answer.report = server(1)
    await fetch()
    rejectSlow(new Error('offline'))
    await slow
    expect(account.usageFailedAt).toBeUndefined()
  })

  it('조회가 실패하고 .claude.json의 billingType이 none이면 구독 만료로 판정한다', async () => {
    const { account, fetch } = setup()
    fs.mkdirSync(account.configDir, { recursive: true })
    fs.writeFileSync(path.join(account.configDir, '.claude.json'), JSON.stringify({ oauthAccount: { billingType: 'none' } }))
    answer.report = reply(null)
    await fetch()
    expect(account.usageFailedAt).toBeGreaterThan(0)
    expect(account.subscriptionBlockedAt).toBeGreaterThan(0)
  })

  it('billingType이 stripe_subscription이거나 파일이 깨져 있으면 실패해도 만료로 보지 않는다', async () => {
    const a = setup()
    fs.mkdirSync(a.account.configDir, { recursive: true })
    fs.writeFileSync(path.join(a.account.configDir, '.claude.json'), JSON.stringify({ oauthAccount: { billingType: 'stripe_subscription' } }))
    answer.report = reply(null)
    await a.fetch()
    expect(a.account.subscriptionBlockedAt).toBeUndefined()

    const b = setup()
    fs.mkdirSync(b.account.configDir, { recursive: true })
    fs.writeFileSync(path.join(b.account.configDir, '.claude.json'), '{broken')
    await b.fetch()
    expect(b.account.subscriptionBlockedAt).toBeUndefined()
  })

  it('billingType이 none이어도 조회가 성공하면 만료로 보지 않는다', async () => {
    const { account, fetch } = setup()
    fs.mkdirSync(account.configDir, { recursive: true })
    fs.writeFileSync(path.join(account.configDir, '.claude.json'), JSON.stringify({ oauthAccount: { billingType: 'none' } }))
    answer.report = server(20)
    await fetch()
    expect(account.subscriptionBlockedAt).toBeUndefined()
  })

  it('billingType이 none이어도 더 새로운 성공 뒤에 늦게 끝난 실패는 만료로 만들지 않는다', async () => {
    const { account, fetch } = setup()
    fs.mkdirSync(account.configDir, { recursive: true })
    fs.writeFileSync(path.join(account.configDir, '.claude.json'), JSON.stringify({ oauthAccount: { billingType: 'none' } }))
    let resolveSlow!: (v: unknown) => void
    answer.report = () => new Promise((r) => (resolveSlow = r))
    const slow = fetch()
    answer.report = server(10)
    await fetch()
    resolveSlow({ subscription_type: 'pro', rate_limits_available: true, rate_limits: null })
    await slow
    expect(account.usageFailedAt).toBeUndefined()
    expect(account.subscriptionBlockedAt).toBeUndefined()
  })
})
