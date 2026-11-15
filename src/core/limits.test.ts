import { describe, expect, it } from 'vitest'
import { FALLBACK_WAIT_MS, applyRateLimit, isLimited, limitedUntilFor, migrateUsage, normalizeResetsAtMs, normalizeUtilizationPercent, toUsageWindow, usageFromReport } from './limits'

describe('limits', () => {
  it('resetsAt: 초 단위는 ms로, ms 단위는 그대로', () => {
    expect(normalizeResetsAtMs(1_800_000_000)).toBe(1_800_000_000_000)
    expect(normalizeResetsAtMs(1_800_000_000_000)).toBe(1_800_000_000_000)
  })
  it('utilization: 비율(<=1)은 퍼센트로, 그 외는 그대로, 0~100으로 제한', () => {
    expect(normalizeUtilizationPercent(0.5)).toBe(50)
    expect(normalizeUtilizationPercent(85)).toBe(85)
    expect(normalizeUtilizationPercent(150)).toBe(100)
    expect(normalizeUtilizationPercent(-1)).toBe(0)
  })
  it('toUsageWindow는 값이 없으면 undefined 유지', () => {
    const info = toUsageWindow({ status: 'allowed' }, 10)
    expect(info).toEqual({ status: 'allowed', resetsAt: undefined, utilizationPercent: undefined, updatedAt: 10 })
  })
  it('applyRateLimit: 5시간/주간을 서로 덮어쓰지 않고 구간별 마지막 값만 갱신', () => {
    let usage = applyRateLimit(undefined, { status: 'allowed', rateLimitType: 'five_hour', utilization: 0.2, resetsAt: 1_800_000_000 }, 1)
    usage = applyRateLimit(usage, { status: 'allowed', rateLimitType: 'seven_day', utilization: 40, resetsAt: 1_800_100_000 }, 2)
    expect(usage?.five_hour).toMatchObject({ utilizationPercent: 20, resetsAt: 1_800_000_000_000, updatedAt: 1 })
    expect(usage?.seven_day).toMatchObject({ utilizationPercent: 40, updatedAt: 2 })
    usage = applyRateLimit(usage, { status: 'allowed_warning', rateLimitType: 'five_hour', utilization: 0.5 }, 3)
    expect(usage?.five_hour).toMatchObject({ utilizationPercent: 50, updatedAt: 3 })
    expect(usage?.seven_day?.utilizationPercent).toBe(40)
  })
  it('applyRateLimit: 표시 대상이 아닌 타입/타입 없음은 저장하지 않는다', () => {
    expect(applyRateLimit(undefined, { status: 'allowed', rateLimitType: 'overage' }, 1)).toBeUndefined()
    expect(applyRateLimit(undefined, { status: 'allowed' }, 1)).toBeUndefined()
    const prev = { five_hour: { status: 'allowed' as const, updatedAt: 1 } }
    expect(applyRateLimit(prev, { status: 'allowed', rateLimitType: 'seven_day_opus' }, 2)).toBe(prev)
  })
  it('migrateUsage: 이전 단일 형식은 버리고 구간 형식은 유지', () => {
    expect(migrateUsage({ status: 'allowed', resetsAt: 5, utilizationPercent: 3, updatedAt: 9 })).toBeUndefined()
    expect(migrateUsage(undefined)).toBeUndefined()
    const ok = { five_hour: { status: 'allowed', updatedAt: 9 } }
    expect(migrateUsage(ok)).toEqual(ok)
  })
  it('isLimited: 미래 시각일 때만 true', () => {
    expect(isLimited({}, 100)).toBe(false)
    expect(isLimited({ limitedUntil: 99 }, 100)).toBe(false)
    expect(isLimited({ limitedUntil: 101 }, 100)).toBe(true)
  })
  it('limitedUntilFor: 초기화 시각이 없거나 과거면 기본 대기', () => {
    expect(limitedUntilFor(5000, 1000)).toBe(5000)
    expect(limitedUntilFor(undefined, 1000)).toBe(1000 + FALLBACK_WAIT_MS)
    expect(limitedUntilFor(500, 1000)).toBe(1000 + FALLBACK_WAIT_MS)
  })
})

describe('usageFromReport', () => {
  it('실제 응답 형태(퍼센트 정수, ISO 시각)를 변환하고 값 없는 구간은 건너뛴다', () => {
    const info = usageFromReport({ five_hour: { utilization: 38, resets_at: '2026-11-15T06:10:00.051432+00:00' }, seven_day: { utilization: null, resets_at: null } }, 5)
    expect(info).toEqual({ five_hour: { status: 'allowed', resetsAt: Date.parse('2026-11-15T06:10:00.051Z'), utilizationPercent: 38, updatedAt: 5 } })
    expect(usageFromReport(null, 1)).toBeUndefined()
    expect(usageFromReport({ five_hour: { utilization: 1, resets_at: null } }, 1)?.five_hour?.utilizationPercent).toBe(1)
  })
})
