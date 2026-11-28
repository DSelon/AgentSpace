import { describe, expect, it } from 'vitest'
import { codexLimitState, codexRejectedResetsAt, codexWindowLabel, usageFromCodex, usageFromCodexRead } from './codexUsage'
import { orderedUsage } from './limits'

describe('codexWindowLabel', () => {
  it('구간 길이(분)를 한국어 이름으로', () => {
    expect(codexWindowLabel(300)).toBe('5시간')
    expect(codexWindowLabel(10080)).toBe('주간')
    expect(codexWindowLabel(1440)).toBe('1일')
    expect(codexWindowLabel(3 * 1440)).toBe('3일')
    expect(codexWindowLabel(90)).toBe('90분')
  })
  it('길이를 모르면 undefined', () => {
    expect(codexWindowLabel(null)).toBeUndefined()
    expect(codexWindowLabel(undefined)).toBeUndefined()
    expect(codexWindowLabel(0)).toBeUndefined()
  })
})

describe('usageFromCodex', () => {
  const now = 1_700_000_000_000
  it('primary/secondary 순서가 아니라 구간 길이로 매핑한다(주간이 primary여도)', () => {
    const u = usageFromCodex({ primary: { usedPercent: 40, windowDurationMins: 10080, resetsAt: 1_700_100_000 }, secondary: null }, now)
    expect(u).toEqual({ seven_day: { status: 'allowed', resetsAt: 1_700_100_000_000, utilizationPercent: 40, updatedAt: now, label: '주간', group: 'codex', mins: 10080 } })
  })
  it('resetsAt은 초 단위를 ms로 바꾸고, 1% 같은 작은 사용률도 그대로 둔다', () => {
    const u = usageFromCodex({ primary: { usedPercent: 1, windowDurationMins: 300, resetsAt: 1_700_003_600 }, secondary: { usedPercent: 0.5, windowDurationMins: 10080, resetsAt: null } }, now)
    expect(u?.five_hour).toMatchObject({ utilizationPercent: 1, resetsAt: 1_700_003_600_000, label: '5시간' })
    expect(u?.seven_day).toMatchObject({ utilizationPercent: 0.5, resetsAt: undefined })
  })
  it('100% 이상이면 rejected', () => {
    expect(usageFromCodex({ primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: 1 } }, now)?.five_hour?.status).toBe('rejected')
  })
  it('5시간·주간이 아닌 구간도 길이로 라벨을 붙여 담는다(요금제마다 다르다)', () => {
    const u = usageFromCodex({ primary: { usedPercent: 5, windowDurationMins: 3 * 1440, resetsAt: 9 }, secondary: { usedPercent: 6, windowDurationMins: 60, resetsAt: 9 } }, now)
    expect(Object.values(u ?? {}).map((w) => w.label).sort()).toEqual(['1시간', '3일'])
  })
  it('길이를 모르는 구간은 역할(기본·보조)로 라벨한다', () => {
    const u = usageFromCodex({ primary: { usedPercent: 5, windowDurationMins: null, resetsAt: null } }, now)
    expect(Object.values(u ?? {})[0].label).toBe('기본')
  })
  it('다른 버킷은 이름을 라벨 앞에 붙이고 버킷별 키로 담는다', () => {
    const u = usageFromCodex({ limitId: 'codex_spark', limitName: 'GPT-5.3-Codex-Spark', primary: { usedPercent: 10, windowDurationMins: 300, resetsAt: 5 } }, now)
    expect(Object.keys(u ?? {})).toEqual(['codex_spark|300m'.replace('300m', 'five_hour')])
    expect(u?.['codex_spark|five_hour']).toMatchObject({ label: 'GPT-5.3-Codex-Spark 5시간', group: 'codex_spark' })
  })
  it('표시할 구간이 없으면 undefined', () => {
    expect(usageFromCodex({ primary: null, secondary: null }, now)).toBeUndefined()
    expect(usageFromCodex(null, now)).toBeUndefined()
  })
})

describe('usageFromCodexRead', () => {
  const now = 1_700_000_000_000
  it('rateLimitsByLimitId의 모든 버킷을 담고, 표시 순서는 기본 버킷이 먼저', () => {
    const u = usageFromCodexRead(
      {
        rateLimits: { limitId: 'codex', primary: { usedPercent: 1, windowDurationMins: 300, resetsAt: 1 } },
        rateLimitsByLimitId: {
          spark: { limitId: 'spark', limitName: 'Spark', primary: { usedPercent: 2, windowDurationMins: 300, resetsAt: 1 } },
          codex: { limitId: 'codex', limitName: null, primary: { usedPercent: 3, windowDurationMins: 300, resetsAt: 1 }, secondary: { usedPercent: 4, windowDurationMins: 10080, resetsAt: 1 } }
        }
      },
      now
    )
    expect(orderedUsage(u).map((w) => w.label)).toEqual(['5시간', '주간', 'Spark 5시간'])
    expect(u?.five_hour.utilizationPercent).toBe(3)
  })
  it('버킷 맵이 없으면 단일 스냅샷을 쓴다', () => {
    expect(usageFromCodexRead({ rateLimits: { primary: { usedPercent: 7, windowDurationMins: 300, resetsAt: null } } }, now)?.five_hour.utilizationPercent).toBe(7)
    expect(usageFromCodexRead({ rateLimits: null, rateLimitsByLimitId: null }, now)).toBeUndefined()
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
  it('모델별 보조 버킷이 가득 차도 계정 한도로 보지 않는다(오탐 방지)', () => {
    expect(codexLimitState({ limitId: 'spark', primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: 5 } })).toEqual({ reached: false })
    expect(codexLimitState({ limitId: 'codex', primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: 5 } }).reached).toBe(true)
  })
})

describe('codexRejectedResetsAt', () => {
  const now = 1000
  it('기본 버킷의 가득 찬 구간 중 가장 늦은 시각만 쓰고, 보조 버킷은 무시한다', () => {
    const usage = {
      five_hour: { status: 'rejected' as const, resetsAt: 5000, updatedAt: 1, group: 'codex' },
      seven_day: { status: 'allowed' as const, resetsAt: 9000, updatedAt: 1, group: 'codex' },
      'spark|five_hour': { status: 'rejected' as const, resetsAt: 99000, updatedAt: 1, group: 'spark' }
    }
    expect(codexRejectedResetsAt(usage, now)).toBe(5000)
    expect(codexRejectedResetsAt({ five_hour: { status: 'allowed', updatedAt: 1 } }, now)).toBeUndefined()
  })
})
