import { describe, expect, it } from 'vitest'
import { FALLBACK_WAIT_MS, applyRateLimit, isFreshReport, isLimited, isReportFailed, isUnconfirmed, limitedUntilFor, mergeReportUsage, migrateUsage, nearestRanks, nextUsageReset, normalizeResetsAtMs, normalizeUtilizationPercent, orderedUsage, toUsageWindow, usageFromReport, usageLabel } from './limits'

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
  it('applyRateLimit: 5시간·주간 외 구간(Opus 주간, 추가 사용 등)도 구간별로 저장하고, 타입이 없으면 저장하지 않는다', () => {
    expect(applyRateLimit(undefined, { status: 'allowed' }, 1)).toBeUndefined()
    const prev = { five_hour: { status: 'allowed' as const, updatedAt: 1 } }
    expect(applyRateLimit(prev, { status: 'allowed' }, 2)).toBe(prev)
    const next = applyRateLimit(prev, { status: 'allowed_warning', rateLimitType: 'seven_day_opus', utilization: 80 }, 2)
    expect(next?.seven_day_opus).toMatchObject({ status: 'allowed_warning', utilizationPercent: 80 })
    expect(next?.five_hour).toBe(prev.five_hour)
    expect(applyRateLimit(undefined, { status: 'rejected', rateLimitType: 'overage' }, 1)?.overage?.status).toBe('rejected')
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

describe('사용량 유지: 새 값을 못 받으면 마지막 값을 유지한다(R4)', () => {
  const T = 1_800_000_000_000 // 5시간 구간 초기화 시각(ms)
  const prev = {
    five_hour: { status: 'allowed' as const, resetsAt: T + 51, utilizationPercent: 38, updatedAt: 1 }, // 조회값(ISO)은 소수 초까지 있다
    seven_day: { status: 'allowed' as const, resetsAt: T + 86_400_000, utilizationPercent: 12, updatedAt: 1 }
  }
  it('같은 구간(이전 초기화 시각 전) 이벤트에 사용률·초기화 시각이 없으면 이전 값을 유지한다(초 단위 시각과 조금 달라도 같은 구간)', () => {
    const a = applyRateLimit(prev, { status: 'allowed', rateLimitType: 'five_hour', resetsAt: T / 1000 }, T - 60_000)
    expect(a?.five_hour).toEqual({ status: 'allowed', resetsAt: T, utilizationPercent: 38, updatedAt: T - 60_000 })
    const b = applyRateLimit(prev, { status: 'allowed', rateLimitType: 'seven_day' }, T - 60_000)
    expect(b?.seven_day).toEqual({ status: 'allowed', resetsAt: T + 86_400_000, utilizationPercent: 12, updatedAt: T - 60_000 })
    expect(b?.five_hour).toBe(prev.five_hour)
  })
  it('이전 구간이 끝난 뒤 이벤트에 사용률이 없으면 새 구간이 시작된 것이므로 0%', () => {
    const a = applyRateLimit(prev, { status: 'allowed', rateLimitType: 'five_hour', resetsAt: (T + 18_000_000) / 1000 }, T + 1000)
    expect(a?.five_hour).toEqual({ status: 'allowed', resetsAt: T + 18_000_000, utilizationPercent: 0, updatedAt: T + 1000 })
  })
  it('한 번도 사용률을 받은 적 없으면 사용률은 비워 둔다', () => {
    expect(applyRateLimit(undefined, { status: 'allowed', rateLimitType: 'five_hour', resetsAt: T / 1000 }, 1)?.five_hour?.utilizationPercent).toBeUndefined()
  })
  it('nextUsageReset: 아직 지나지 않은 구간 초기화 시각 중 가장 빠른 것(재조회 타이머용)', () => {
    expect(nextUsageReset(prev, T - 1)).toBe(T + 51)
    expect(nextUsageReset(prev, T + 51)).toBe(T + 86_400_000)
    expect(nextUsageReset(prev, T + 86_400_000)).toBeUndefined()
    expect(nextUsageReset({ five_hour: { status: 'allowed', updatedAt: 1 } }, 0)).toBeUndefined()
    expect(nextUsageReset(undefined, 0)).toBeUndefined()
  })
})

describe('usageFromReport: 요금제별 구간', () => {
  it('rate_limits의 모든 구간(opus·앱, 모르는 새 구간)과 모델별 주간·추가 사용을 담는다', () => {
    const w = (u: number) => ({ utilization: u, resets_at: '2026-11-15T06:10:00Z' })
    const info = usageFromReport(
      { five_hour: w(10), seven_day: w(20), seven_day_opus: w(30), seven_day_sonnet: null, seven_day_oauth_apps: w(5), seven_day_future_x: w(7), model_scoped: [{ display_name: 'Fable', utilization: 55, resets_at: null }], extra_usage: { is_enabled: true, utilization: 12, monthly_limit: 1, used_credits: 1 } },
      1
    )
    expect(Object.keys(info ?? {}).sort()).toEqual(['five_hour', 'model:Fable', 'overage', 'seven_day', 'seven_day_future_x', 'seven_day_oauth_apps', 'seven_day_opus'])
    expect(info?.['model:Fable']).toMatchObject({ label: 'Fable 주간', utilizationPercent: 55 })
    expect(info?.overage.utilizationPercent).toBe(12)
  })
  it('추가 사용이 꺼져 있으면 담지 않는다', () => {
    expect(usageFromReport({ extra_usage: { is_enabled: false, utilization: 50 } }, 1)).toBeUndefined()
  })
  it('100%면 rejected', () => {
    expect(usageFromReport({ seven_day_opus: { utilization: 100, resets_at: null } }, 1)?.seven_day_opus.status).toBe('rejected')
  })
})

describe('라벨·순서', () => {
  it('한국어 라벨: 알려진 키, seven_day_<이름>, 저장된 label 우선', () => {
    expect(usageLabel('five_hour')).toBe('5시간')
    expect(usageLabel('seven_day')).toBe('주간')
    expect(usageLabel('seven_day_opus')).toBe('Opus 주간')
    expect(usageLabel('seven_day_haiku_x')).toBe('Haiku x 주간')
    expect(usageLabel('overage')).toBe('추가 사용')
    expect(usageLabel('x', { label: '내 라벨' })).toBe('내 라벨')
  })
  it('짧은 구간이 먼저, 추가 사용은 마지막', () => {
    const win = { status: 'allowed' as const, updatedAt: 1 }
    const keys = orderedUsage({ overage: win, seven_day_opus: win, seven_day: win, five_hour: win }).map((x) => x.key)
    expect(keys).toEqual(['five_hour', 'seven_day', 'seven_day_opus', 'overage'])
  })
})

describe('mergeReportUsage', () => {
  it('조회 결과로 바꾸되 이벤트로만 오는 추가 사용은 유지한다', () => {
    const win = { status: 'allowed' as const, updatedAt: 1 }
    const next = mergeReportUsage({ five_hour: win, seven_day_opus: win, overage: { ...win, status: 'rejected' as const } }, { five_hour: { ...win, updatedAt: 2 } })
    expect(Object.keys(next).sort()).toEqual(['five_hour', 'overage'])
    expect(next.five_hour.updatedAt).toBe(2)
  })
})

describe('nearestRanks', () => {
  it('사용률이 높은 구간이 앞 순위이고 값이 없으면 뒤로 간다(상단 바에서 남길 구간)', () => {
    expect(nearestRanks([10, 90, undefined, 90])).toEqual([2, 0, 3, 1])
  })
})

describe('조회 결과 판정', () => {
  it('limits나 model_scoped가 배열이면 서버가 답한 응답, 둘 다 없으면 이전 값', () => {
    expect(isFreshReport({ limits: [] })).toBe(true)
    expect(isFreshReport({ model_scoped: [] })).toBe(true)
    expect(isFreshReport({ five_hour: null })).toBe(false)
    expect(isFreshReport(null)).toBe(false)
  })
  it('한도가 있는 요금제인데 서버의 답이 없으면 실패, 한도가 없으면(API 키) 실패가 아니다', () => {
    expect(isReportFailed({ rate_limits: null, rate_limits_available: true })).toBe(true)
    expect(isReportFailed({ rate_limits: { five_hour: null }, rate_limits_available: true })).toBe(true)
    expect(isReportFailed({ rate_limits: null, rate_limits_available: false })).toBe(false)
    expect(isReportFailed({ rate_limits: { limits: [] }, rate_limits_available: true })).toBe(false)
  })
  it('실패가 마지막 갱신보다 나중이면 미확인', () => {
    expect(isUnconfirmed({ updatedAt: 10 }, undefined)).toBe(false)
    expect(isUnconfirmed({ updatedAt: 10 }, 9)).toBe(false)
    expect(isUnconfirmed({ updatedAt: 10 }, 11)).toBe(true)
  })
})
