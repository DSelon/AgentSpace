import type { UsageInfo } from '../shared/types'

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
}

export function toUsageInfo(raw: RawRateLimit, now: number): UsageInfo {
  return {
    status: raw.status,
    resetsAt: raw.resetsAt === undefined ? undefined : normalizeResetsAtMs(raw.resetsAt),
    utilizationPercent: raw.utilization === undefined ? undefined : normalizeUtilizationPercent(raw.utilization),
    updatedAt: now
  }
}

export function isLimited(account: { limitedUntil?: number }, now: number): boolean {
  return account.limitedUntil !== undefined && account.limitedUntil > now
}

/** 한도 도달 시 계정에 기록할 초기화 시각 */
export function limitedUntilFor(resetsAtMs: number | undefined, now: number): number {
  return resetsAtMs !== undefined && resetsAtMs > now ? resetsAtMs : now + FALLBACK_WAIT_MS
}
