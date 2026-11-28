import type { UsageInfo, UsageWindow, UsageWindowKey } from '../shared/types'

/** Codex 한도 구간(app-server RateLimitWindow). resetsAt은 초 단위(unix) */
export interface CodexRateWindow {
  usedPercent: number
  windowDurationMins: number | null
  resetsAt: number | null
}

export interface CodexRateLimits {
  primary?: CodexRateWindow | null
  secondary?: CodexRateWindow | null
}

const DAY_MINS = 24 * 60

/**
 * 구간 길이(분)로 표시 구간을 판별한다. 하루 이하는 5시간 세션, 사흘 이상은 주간. 그 사이거나 길이를 모르면 표시하지 않는다.
 * primary/secondary 순서로 판단하지 않는다(플랜에 따라 한 구간만 오거나 순서가 다를 수 있다).
 */
export function codexWindowKey(windowDurationMins: number | null | undefined): UsageWindowKey | undefined {
  if (typeof windowDurationMins !== 'number' || !(windowDurationMins > 0)) return undefined
  if (windowDurationMins <= DAY_MINS) return 'five_hour'
  if (windowDurationMins >= 3 * DAY_MINS) return 'seven_day'
  return undefined
}

function toWindow(w: CodexRateWindow, now: number): UsageWindow {
  const percent = Math.min(100, Math.max(0, w.usedPercent))
  return {
    status: percent >= 100 ? 'rejected' : 'allowed',
    resetsAt: typeof w.resetsAt === 'number' ? w.resetsAt * 1000 : undefined,
    utilizationPercent: percent,
    updatedAt: now
  }
}

/** account/rateLimits/read 의 rateLimits를 UsageInfo로. 5시간/주간으로 판별되는 구간만 담는다 */
export function usageFromCodex(limits: CodexRateLimits | null | undefined, now: number): UsageInfo | undefined {
  if (!limits) return undefined
  const out: UsageInfo = {}
  for (const w of [limits.primary, limits.secondary]) {
    if (!w || typeof w.usedPercent !== 'number') continue
    const key = codexWindowKey(w.windowDurationMins)
    if (key) out[key] = toWindow(w, now)
  }
  return Object.keys(out).length > 0 ? out : undefined
}

/** 한도에 도달한 구간이 있으면 그 초기화 시각 중 가장 늦은 것(ms). 도달하지 않았으면 undefined, 도달했지만 시각을 모르면 reached만 true */
export function codexLimitState(limits: CodexRateLimits | null | undefined): { reached: boolean; resetsAt?: number } {
  const full = [limits?.primary, limits?.secondary].filter((w): w is CodexRateWindow => !!w && w.usedPercent >= 100)
  if (full.length === 0) return { reached: false }
  const times = full.map((w) => w.resetsAt).filter((t): t is number => typeof t === 'number')
  return { reached: true, ...(times.length > 0 ? { resetsAt: Math.max(...times) * 1000 } : {}) }
}
