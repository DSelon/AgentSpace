import type { UsageInfo, UsageWindow, UsageWindowKey } from '../shared/types'

/** 한도 도달인데 초기화 시각을 모를 때 다시 시도하기까지의 기본 대기(ms) */
export const FALLBACK_WAIT_MS = 30 * 60 * 1000

/** resetsAt 단위가 문서에 명시되어 있지 않아 초/밀리초 모두 ms로 정규화한다(1e12 미만이면 초로 간주). */
export function normalizeResetsAtMs(value: number): number {
  return value < 1e12 ? value * 1000 : value
}

/**
 * utilization 단위(0~1 비율인지 0~100 퍼센트인지)도 문서에 없다.
 * 1 이하면 비율로 보고 100을 곱한다. 정확하지 않을 수 있어 HANDOFF에 미검증으로 기록했다.
 */
export function normalizeUtilizationPercent(value: number): number {
  const percent = value <= 1 ? value * 100 : value
  return Math.min(100, Math.max(0, percent))
}

export interface RawRateLimit {
  status: 'allowed' | 'allowed_warning' | 'rejected'
  resetsAt?: number
  utilization?: number
  /** 'five_hour' | 'seven_day' | 'seven_day_opus' | 'overage' 등 */
  rateLimitType?: string
}

export function toUsageWindow(raw: RawRateLimit, now: number): UsageWindow {
  return {
    status: raw.status,
    resetsAt: raw.resetsAt === undefined ? undefined : normalizeResetsAtMs(raw.resetsAt),
    utilizationPercent: raw.utilization === undefined ? undefined : normalizeUtilizationPercent(raw.utilization),
    updatedAt: now
  }
}

/** 표시 대상 구간(5시간/주간)이면 그 키, 아니면 undefined(한도 판단에는 계속 쓰지만 표시/저장하지 않는다). */
export function usageWindowKey(rateLimitType: string | undefined): UsageWindowKey | undefined {
  return rateLimitType === 'five_hour' || rateLimitType === 'seven_day' ? rateLimitType : undefined
}

/**
 * 구간별로 마지막 값만 갱신한 새 UsageInfo. 표시 대상이 아닌 타입이면 그대로 돌려준다.
 * 이벤트에 사용률·초기화 시각이 없으면(경고 구간이 아니면 보통 없다) 같은 구간(이전 초기화 시각 전)이면 이전 값을 유지하고,
 * 이전 구간이 이미 끝났으면 새 구간이 시작된 것이므로 사용률은 0으로 둔다.
 */
export function applyRateLimit(prev: UsageInfo | undefined, raw: RawRateLimit, now: number): UsageInfo | undefined {
  const key = usageWindowKey(raw.rateLimitType)
  if (!key) return prev
  const next = toUsageWindow(raw, now)
  const last = prev?.[key]
  if (last) {
    const same = last.resetsAt === undefined || last.resetsAt > now
    next.resetsAt ??= same ? last.resetsAt : undefined
    next.utilizationPercent ??= same ? last.utilizationPercent : 0
  }
  return { ...prev, [key]: next }
}

/** 아직 지나지 않은 구간 초기화 시각 중 가장 빠른 것(지나면 바로 다시 조회하기 위해) */
export function nextUsageReset(usage: UsageInfo | undefined, now: number): number | undefined {
  const times = [usage?.five_hour?.resetsAt, usage?.seven_day?.resetsAt].filter((t): t is number => t !== undefined && t > now)
  return times.length > 0 ? Math.min(...times) : undefined
}

/** 저장 파일의 usage를 읽는다. 구간 구분이 없던 이전 형식(최상위에 status/updatedAt)은 어느 구간인지 알 수 없어 버린다. */
export function migrateUsage(raw: unknown): UsageInfo | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined
  const out: UsageInfo = {}
  for (const key of ['five_hour', 'seven_day'] as const) {
    const w = (raw as Record<string, unknown>)[key]
    if (typeof w === 'object' && w !== null && typeof (w as UsageWindow).updatedAt === 'number') out[key] = w as UsageWindow
  }
  return Object.keys(out).length > 0 ? out : undefined
}

export function isLimited(account: { limitedUntil?: number }, now: number): boolean {
  return account.limitedUntil !== undefined && account.limitedUntil > now
}

/** 한도 도달 시 계정에 기록할 초기화 시각 */
export function limitedUntilFor(resetsAtMs: number | undefined, now: number): number {
  return resetsAtMs !== undefined && resetsAtMs > now ? resetsAtMs : now + FALLBACK_WAIT_MS
}

/** SDK usage 조회 응답(rate_limits)의 한 구간. utilization은 0~100 퍼센트(실제 응답 38, 27로 확인), resets_at은 ISO 문자열 */
export interface ReportedWindow {
  utilization: number | null
  resets_at: string | null
}

/** 실행 없이 조회한 사용량을 UsageInfo로. 5시간/주간 중 값이 있는 구간만 담고, 하나도 없으면 undefined. */
export function usageFromReport(
  report: { five_hour?: ReportedWindow | null; seven_day?: ReportedWindow | null } | null | undefined,
  now: number
): UsageInfo | undefined {
  if (!report) return undefined
  const out: UsageInfo = {}
  for (const key of ['five_hour', 'seven_day'] as const) {
    const w = report[key]
    if (!w || typeof w.utilization !== 'number') continue
    const percent = Math.min(100, Math.max(0, w.utilization))
    const resetsAt = w.resets_at ? Date.parse(w.resets_at) : NaN
    out[key] = { status: percent >= 100 ? 'rejected' : 'allowed', resetsAt: Number.isNaN(resetsAt) ? undefined : resetsAt, utilizationPercent: percent, updatedAt: now }
  }
  return Object.keys(out).length > 0 ? out : undefined
}
