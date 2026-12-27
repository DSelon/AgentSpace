import type { UsageInfo, UsageWindow } from '../shared/types'
import { DEFAULT_BUCKET } from './limits'
import { codexModelName } from './modelName'

/** Codex 한도 구간(app-server RateLimitWindow). resetsAt은 초 단위(unix) */
export interface CodexRateWindow {
  usedPercent: number
  windowDurationMins: number | null
  resetsAt: number | null
}

/** 한도 버킷 하나의 스냅샷(app-server RateLimitSnapshot). limitId가 없으면 기본 버킷 */
export interface CodexRateLimits {
  limitId?: string | null
  limitName?: string | null
  primary?: CodexRateWindow | null
  secondary?: CodexRateWindow | null
}

const DAY_MINS = 24 * 60

/** 구간 길이(분)의 한국어 이름: 300→5시간, 10080→주간, 1440→1일, 그 밖은 일·시간·분. 길이를 모르면 undefined */
export function codexWindowLabel(mins: number | null | undefined): string | undefined {
  if (typeof mins !== 'number' || !(mins > 0)) return undefined
  if (mins === 7 * DAY_MINS) return '주간'
  if (mins % DAY_MINS === 0) return `${mins / DAY_MINS}일`
  if (mins % 60 === 0) return `${mins / 60}시간`
  return `${mins}분`
}

function toWindow(w: CodexRateWindow, now: number, extra: Partial<UsageWindow>): UsageWindow {
  const percent = Math.min(100, Math.max(0, w.usedPercent))
  return {
    status: percent >= 100 ? 'rejected' : 'allowed',
    resetsAt: typeof w.resetsAt === 'number' ? w.resetsAt * 1000 : undefined,
    utilizationPercent: percent,
    updatedAt: now,
    ...extra
  }
}

const isDefault = (id: string | null | undefined): boolean => !id || id === DEFAULT_BUCKET

/**
 * 버킷 하나의 스냅샷을 UsageInfo로. 구간 길이로 라벨을 붙이고(primary/secondary 순서와 무관), 있는 구간만 담는다.
 * 기본 버킷의 5시간·주간은 Claude와 같은 키(five_hour, seven_day)를 쓴다. 다른 버킷은 버킷 이름을 라벨 앞에 붙인다.
 */
export function usageFromCodex(limits: CodexRateLimits | null | undefined, now: number): UsageInfo | undefined {
  if (!limits) return undefined
  const bucket = limits.limitId || DEFAULT_BUCKET
  const prefix = isDefault(limits.limitId) ? '' : `${codexModelName(limits.limitName ?? undefined) ?? (limits.limitName || limits.limitId)} `
  const out: UsageInfo = {}
  ;([['primary', limits.primary], ['secondary', limits.secondary]] as const).forEach(([role, w]) => {
    if (!w || typeof w.usedPercent !== 'number') return
    const mins = typeof w.windowDurationMins === 'number' && w.windowDurationMins > 0 ? w.windowDurationMins : undefined
    const span = codexWindowLabel(mins) ?? (role === 'primary' ? '기본' : '보조')
    const base = mins === 300 ? 'five_hour' : mins === 7 * DAY_MINS ? 'seven_day' : mins ? `${mins}m` : role
    const key = isDefault(limits.limitId) && (base === 'five_hour' || base === 'seven_day') ? base : `${bucket}|${base}`
    out[key] = toWindow(w, now, { label: `${prefix}${span}`, group: bucket, ...(mins ? { mins } : {}) })
  })
  return Object.keys(out).length > 0 ? out : undefined
}

/** account/rateLimits/read 응답의 전 버킷(rateLimitsByLimitId)을 UsageInfo로. 없으면 단일 스냅샷(rateLimits)을 쓴다 */
export function usageFromCodexRead(res: { rateLimits?: CodexRateLimits | null; rateLimitsByLimitId?: Record<string, CodexRateLimits | undefined> | null } | null | undefined, now: number): UsageInfo | undefined {
  if (!res) return undefined
  const snaps = Object.entries(res.rateLimitsByLimitId ?? {}).flatMap(([id, s]) => (s ? [{ ...s, limitId: s.limitId || id }] : []))
  if (snaps.length === 0 && res.rateLimits) snaps.push(res.rateLimits as CodexRateLimits & { limitId: string })
  const out: UsageInfo = {}
  for (const s of snaps) Object.assign(out, usageFromCodex(s, now))
  return Object.keys(out).length > 0 ? out : undefined
}

/**
 * 한도에 도달한 구간이 있으면 그 초기화 시각 중 가장 늦은 것(ms). 도달하지 않았으면 undefined, 도달했지만 시각을 모르면 reached만 true.
 * 모델별 보조 버킷은 그 모델만 막으므로 기본 버킷의 가득 찬 구간만 계정 한도로 본다.
 */
export function codexLimitState(limits: CodexRateLimits | null | undefined): { reached: boolean; resetsAt?: number } {
  if (!limits || !isDefault(limits.limitId)) return { reached: false }
  const full = [limits.primary, limits.secondary].filter((w): w is CodexRateWindow => !!w && w.usedPercent >= 100)
  if (full.length === 0) return { reached: false }
  const times = full.map((w) => w.resetsAt).filter((t): t is number => typeof t === 'number')
  return { reached: true, ...(times.length > 0 ? { resetsAt: Math.max(...times) * 1000 } : {}) }
}

/** 저장된 사용량에서 계정 한도로 볼 구간(기본 버킷, 가득 참, 아직 안 풀림) 중 가장 늦은 초기화 시각 */
export function codexRejectedResetsAt(usage: UsageInfo | undefined, now: number): number | undefined {
  const times = Object.values(usage ?? {})
    .filter((w) => isDefault(w.group) && w.status === 'rejected' && (w.resetsAt ?? 0) > now)
    .map((w) => w.resetsAt as number)
  return times.length > 0 ? Math.max(...times) : undefined
}
