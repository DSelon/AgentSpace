import { describe, expect, it } from 'vitest'
import { codexLimitState, codexWindowKey, usageFromCodex } from './codexUsage'

describe('codexWindowKey', () => {
  it('구간 길이(분)로 5시간/주간을 판별한다', () => {
    expect(codexWindowKey(300)).toBe('five_hour')
    expect(codexWindowKey(10080)).toBe('seven_day')
  })
  it('길이를 모르거나 어느 쪽도 아니면 표시하지 않는다', () => {
    expect(codexWindowKey(null)).toBeUndefined()
    expect(codexWindowKey(undefined)).toBeUndefined()
    expect(codexWindowKey(0)).toBeUndefined()
    expect(codexWindowKey(2 * 24 * 60)).toBeUndefined()
  })
})

describe('usageFromCodex', () => {
  const now = 1_700_000_000_000
  it('primary/secondary 순서가 아니라 구간 길이로 매핑한다(주간이 primary여도)', () => {
    const u = usageFromCodex({ primary: { usedPercent: 40, windowDurationMins: 10080, resetsAt: 1_700_100_000 }, secondary: null }, now)
    expect(u).toEqual({ seven_day: { status: 'allowed', resetsAt: 1_700_100_000_000, utilizationPercent: 40, updatedAt: now } })
  })
  it('resetsAt은 초 단위를 ms로 바꾸고, 1% 같은 작은 사용률도 그대로 둔다', () => {
    const u = usageFromCodex({ primary: { usedPercent: 1, windowDurationMins: 300, resetsAt: 1_700_003_600 }, secondary: { usedPercent: 0.5, windowDurationMins: 10080, resetsAt: null } }, now)
    expect(u?.five_hour).toMatchObject({ utilizationPercent: 1, resetsAt: 1_700_003_600_000 })
    expect(u?.seven_day).toMatchObject({ utilizationPercent: 0.5, resetsAt: undefined })
  })
  it('100% 이상이면 rejected', () => {
    expect(usageFromCodex({ primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: 1 } }, now)?.five_hour?.status).toBe('rejected')
  })
  it('표시할 구간이 없으면 undefined', () => {
    expect(usageFromCodex({ primary: { usedPercent: 5, windowDurationMins: null, resetsAt: null } }, now)).toBeUndefined()
    expect(usageFromCodex(null, now)).toBeUndefined()
  })
})

describe('codexLimitState', () => {
  it('가득 찬 구간이 없으면 도달 아님', () => {
    expect(codexLimitState({ primary: { usedPercent: 99, windowDurationMins: 300, resetsAt: 5 } })).toEqual({ reached: false })
  })
  it('가득 찬 구간들 중 가장 늦은 초기화 시각(ms)', () => {
    const s = codexLimitState({ primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: 100 }, secondary: { usedPercent: 100, windowDurationMins: 10080, resetsAt: 500 } })
    expect(s).toEqual({ reached: true, resetsAt: 500_000 })
  })
  it('초기화 시각을 모르면 도달만 알린다', () => {
    expect(codexLimitState({ primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: null } })).toEqual({ reached: true })
  })
})
