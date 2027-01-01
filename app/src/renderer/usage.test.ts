import { describe, expect, it } from 'vitest'
import { shownUsage, usageProblem, usageView } from './usage'
import type { UsageWindow } from '../shared/types'

describe('shownUsage', () => {
  const win = (label: string, mins: number) => ({ status: 'allowed' as const, updatedAt: 0, label, mins })
  const usage = { a: win('Gemini 5시간', 300), b: win('Gemini 주간', 10080), c: win('Claude and GPT 5시간', 300) }

  it('Antigravity는 Gemini 구간만 접두사 없이, 다른 제공자는 그대로', () => {
    expect(shownUsage('antigravity', usage).map((w) => w.label)).toEqual(['5시간', '주간'])
    expect(shownUsage('claude', usage)).toHaveLength(3)
    expect(shownUsage('codex', usage)).toHaveLength(3)
  })
})

describe('usageView', () => {
  const now = new Date(2026, 10, 15, 14, 0).getTime()
  const w = (o: Partial<UsageWindow>): UsageWindow => ({ status: 'allowed', updatedAt: now - 60_000, ...o })
  it('조회 실패 뒤의 구간은 미확인으로 두고, 초기화 시각이 지났으면 0%로 보지 않고 비운다', () => {
    expect(usageView(w({ utilizationPercent: 40, resetsAt: now + 3_600_000 }), now, now)).toMatchObject({ percent: '40%', unconfirmed: true, updated: expect.stringContaining('조회 실패') })
    expect(usageView(w({ utilizationPercent: 91, resetsAt: now - 1 }), now, now)).toMatchObject({ percent: '', value: undefined, reset: '', unconfirmed: true })
    expect(usageView(w({ utilizationPercent: 91, resetsAt: now - 1 }), now, now - 120_000)).toMatchObject({ percent: '0%' })
  })
  it('값이 있으면 반올림한 사용률과 초기화 시각', () => {
    expect(usageView(w({ utilizationPercent: 37.6, resetsAt: now + 3_600_000 }), now)).toMatchObject({ percent: '38%', value: 38, reset: '15:00' })
  })
  it('초기화 시각이 지난 구간은 새 구간이 시작됐으므로 0%(초기화 시각은 다음 조회로 채운다)', () => {
    expect(usageView(w({ utilizationPercent: 100, resetsAt: now }), now)).toMatchObject({ percent: '0%', value: 0, reset: '' })
    expect(usageView(w({ resetsAt: now - 1 }), now)).toMatchObject({ percent: '0%', value: 0 })
  })
  it('한 번도 받은 적 없으면 자리표시 문자 없이 빈 칸', () => {
    const v = usageView(undefined, now)
    expect([v.percent, v.value, v.reset]).toEqual(['', undefined, ''])
  })
  it('한 칸만 없으면 그 칸만 빈다', () => {
    expect(usageView(w({ utilizationPercent: 5 }), now)).toMatchObject({ percent: '5%', value: 5, reset: '' })
    expect(usageView(w({ resetsAt: now + 3_600_000 }), now)).toMatchObject({ percent: '', value: undefined, reset: '15:00' })
  })
})

describe('usageProblem', () => {
  it('구독 만료는 받은 구간이 있어도, 조회 실패는 받은 구간이 없을 때만 게이지 대신 보인다', () => {
    expect(usageProblem({ subscriptionBlockedAt: 1, usageFailedAt: 2 }, 2)).toMatchObject({ kind: 'blocked', label: '구독 만료' })
    expect(usageProblem({ usageFailedAt: 2 }, 0)).toMatchObject({ kind: 'failed', label: '조회 실패' })
    expect(usageProblem({ usageFailedAt: 2 }, 1)).toBeUndefined()
    expect(usageProblem({}, 0)).toBeUndefined()
  })
})
