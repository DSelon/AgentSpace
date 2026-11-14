import { describe, expect, it } from 'vitest'
import { FALLBACK_WAIT_MS, isLimited, limitedUntilFor, normalizeResetsAtMs, normalizeUtilizationPercent, toUsageInfo } from './limits'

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
  it('toUsageInfo는 값이 없으면 undefined 유지', () => {
    const info = toUsageInfo({ status: 'allowed' }, 10)
    expect(info).toEqual({ status: 'allowed', resetsAt: undefined, utilizationPercent: undefined, updatedAt: 10 })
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
