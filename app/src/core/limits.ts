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

/** 알려진 Claude 구간의 표시 이름·길이(분). 모르는 구간은 키에서 유추한다 */
const KNOWN: Record<string, { label: string; mins: number }> = {
  five_hour: { label: '5시간', mins: 300 },
  seven_day: { label: '주간', mins: 10080 },
  seven_day_opus: { label: 'Opus 주간', mins: 10080 },
  seven_day_sonnet: { label: 'Sonnet 주간', mins: 10080 },
  seven_day_oauth_apps: { label: '앱 주간', mins: 10080 },
  seven_day_overage_included: { label: '주간(추가분 포함)', mins: 10080 },
  overage: { label: '추가 사용', mins: Number.MAX_SAFE_INTEGER }
}

const titleCase = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1)

/** 구간의 한국어 표시 이름. 저장된 label이 우선이고, 알려진 키, seven_day_<이름>(<이름> 주간) 순으로 정한다 */
export function usageLabel(key: string, w?: Pick<UsageWindow, 'label'>): string {
  if (w?.label) return w.label
  if (KNOWN[key]) return KNOWN[key].label
  const m = /^seven_day_(.+)$/.exec(key)
  if (m) return `${titleCase(m[1].replace(/_/g, ' '))} 주간`
  return key.replace(/_/g, ' ')
}

/** 표시 순서: 버킷 없는(또는 기본) 구간이 먼저, 그 안에서 짧은 구간부터 */
export function orderedUsage(usage: UsageInfo | undefined): { key: string; label: string; window: UsageWindow }[] {
  const rank = (key: string, w: UsageWindow): [number, string, number] => [w.group && w.group !== DEFAULT_BUCKET ? 1 : 0, w.group && w.group !== DEFAULT_BUCKET ? w.group : '', w.mins ?? KNOWN[key]?.mins ?? (key.startsWith('seven_day') ? 10080 : 1e9)]
  return Object.entries(usage ?? {})
    .map(([key, window]) => ({ key, label: usageLabel(key, window), window }))
    .sort((a, b) => {
      const ra = rank(a.key, a.window)
      const rb = rank(b.key, b.window)
      return ra[0] - rb[0] || ra[1].localeCompare(rb[1]) || ra[2] - rb[2] || a.key.localeCompare(b.key)
    })
}

/** 구간마다 한도에 가까운 순위(0이 가장 가깝다). 값이 없으면 뒤로, 같으면 원래 순서 */
export function nearestRanks(values: (number | undefined)[]): number[] {
  const order = values.map((v, i) => [v ?? -1, i]).sort((a, b) => b[0] - a[0] || a[1] - b[1])
  const ranks = new Array<number>(values.length)
  order.forEach(([, i], rank) => (ranks[i] = rank))
  return ranks
}

/** Codex의 기본 한도 버킷 id(모델별 보조 버킷과 구분한다) */
export const DEFAULT_BUCKET = 'codex'

/**
 * 구간별로 마지막 값만 갱신한 새 UsageInfo. rateLimitType이 없으면 그대로 돌려준다.
 * 이벤트에 사용률·초기화 시각이 없으면(경고 구간이 아니면 보통 없다) 같은 구간(이전 초기화 시각 전)이면 이전 값을 유지하고,
 * 이전 구간이 이미 끝났으면 새 구간이 시작된 것이므로 사용률은 0으로 둔다.
 */
export function applyRateLimit(prev: UsageInfo | undefined, raw: RawRateLimit, now: number): UsageInfo | undefined {
  const key = raw.rateLimitType
  if (!key) return prev
  const next = toUsageWindow(raw, now)
  const last = prev?.[key]
  if (last) {
    const same = last.resetsAt === undefined || last.resetsAt > now
    next.resetsAt ??= same ? last.resetsAt : undefined
    next.utilizationPercent ??= same ? last.utilizationPercent : 0
    if (last.label) next.label = last.label
  }
  return { ...prev, [key]: next }
}

/** 아직 지나지 않은 구간 초기화 시각 중 가장 빠른 것(지나면 바로 다시 조회하기 위해) */
export function nextUsageReset(usage: UsageInfo | undefined, now: number): number | undefined {
  const times = Object.values(usage ?? {}).map((w) => w.resetsAt).filter((t): t is number => t !== undefined && t > now)
  return times.length > 0 ? Math.min(...times) : undefined
}

/** 저장 파일의 usage를 읽는다. 구간 구분이 없던 이전 형식(최상위에 status/updatedAt)은 어느 구간인지 알 수 없어 버린다. */
export function migrateUsage(raw: unknown): UsageInfo | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined
  const out: UsageInfo = {}
  for (const [key, w] of Object.entries(raw)) {
    if (typeof w === 'object' && w !== null && typeof (w as UsageWindow).updatedAt === 'number' && typeof (w as UsageWindow).status === 'string') out[key] = w as UsageWindow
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

type ReportEntry = ReportedWindow | null | undefined

function reportWindow(w: ReportEntry, now: number, extra: Partial<UsageWindow> = {}): UsageWindow | undefined {
  if (!w || typeof w !== 'object' || typeof w.utilization !== 'number') return undefined
  const percent = Math.min(100, Math.max(0, w.utilization))
  const resetsAt = w.resets_at ? Date.parse(w.resets_at) : NaN
  return { status: percent >= 100 ? 'rejected' : 'allowed', resetsAt: Number.isNaN(resetsAt) ? undefined : resetsAt, utilizationPercent: percent, updatedAt: now, ...extra }
}

/**
 * 실행 없이 조회한 사용량(rate_limits)을 UsageInfo로. 있는 구간만 담는다: five_hour·seven_day·seven_day_opus 등 {utilization, resets_at}
 * 모양의 모든 항목, 모델별 주간(model_scoped), 추가 사용(extra_usage). 하나도 없으면 undefined.
 */
export function usageFromReport(report: Record<string, unknown> | null | undefined, now: number): UsageInfo | undefined {
  if (!report) return undefined
  const out: UsageInfo = {}
  for (const [key, value] of Object.entries(report)) {
    if (key === 'model_scoped' || key === 'extra_usage') continue
    const w = reportWindow(value as ReportEntry, now)
    if (w) out[key] = w
  }
  const scoped = report.model_scoped
  if (Array.isArray(scoped)) {
    for (const m of scoped as { display_name?: unknown; utilization?: number | null; resets_at?: string | null }[]) {
      const name = typeof m?.display_name === 'string' ? m.display_name : ''
      const w = name ? reportWindow(m as ReportedWindow, now, { label: `${name} 주간`, mins: 10080 }) : undefined
      if (w) out[`model:${name}`] = w
    }
  }
  const extra = report.extra_usage as { is_enabled?: boolean; utilization?: number | null } | null | undefined
  if (extra?.is_enabled) {
    const w = reportWindow({ utilization: extra.utilization ?? null, resets_at: null }, now)
    if (w) out.overage = w
  }
  return Object.keys(out).length > 0 ? out : undefined
}

/**
 * 서버가 답한 응답인지: limits 또는 model_scoped가 배열이다(60초 안에 다시 물어 서버에 가지 않은 답에도 model_scoped가 있다).
 * 서버 조회에 실패해 CLI가 이전 값으로 답하면 둘 다 없다. 모델 행이 가려진 정상 응답에는 model_scoped가 없다
 */
export function isFreshReport(rateLimits: object | null | undefined): boolean {
  const r = rateLimits as { limits?: unknown; model_scoped?: unknown } | null | undefined
  return Array.isArray(r?.limits) || Array.isArray(r?.model_scoped)
}

/** usage 조회가 실패인지: 한도가 있는 요금제인데 서버가 답한 값이 없다(API 키처럼 한도가 없으면 실패가 아니다) */
export function isReportFailed(report: { rate_limits?: object | null; rate_limits_available?: boolean }): boolean {
  return report.rate_limits_available !== false && !isFreshReport(report.rate_limits)
}

/** 그 구간을 마지막으로 받은 뒤에 조회가 실패했으면 지금 값은 확인되지 않은 것이다 */
export function isUnconfirmed(w: Pick<UsageWindow, 'updatedAt'>, failedAt: number | undefined): boolean {
  return failedAt !== undefined && failedAt > w.updatedAt
}

/** 조회 결과에 없는 구간 중 이벤트로만 오는 것(추가 사용 등)은 조회가 와도 지우지 않는다 */
export function mergeReportUsage(prev: UsageInfo | undefined, report: UsageInfo): UsageInfo {
  const eventOnly = Object.fromEntries(Object.entries(prev ?? {}).filter(([k]) => k === 'overage' || k === 'seven_day_overage_included'))
  return { ...eventOnly, ...report }
}
