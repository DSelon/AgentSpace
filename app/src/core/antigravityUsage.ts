import type { AntigravityModelInfo, UsageInfo, UsageWindow } from '../shared/types'
import { groupAgyModels } from './antigravityModels'
import { isObj, str, type Obj } from './guards'
import { normalizeResetsAtMs } from './limits'

/** 구간 종류(agy usage의 window)의 길이(분)와 한국어 이름 */
const WINDOWS: Record<string, { mins: number; label: string }> = {
  '5h': { mins: 5 * 60, label: '5시간' },
  weekly: { mins: 7 * 24 * 60, label: '주간' },
  daily: { mins: 24 * 60, label: '일간' },
  hourly: { mins: 60, label: '시간' }
}

/** `agy usage --json` 출력에서 groups 배열을 찾는다(command.data.groups가 기본이고, 감싸는 모양이 달라도 찾는다) */
function findGroups(v: unknown, depth = 0): Obj[] | undefined {
  if (!isObj(v) || depth > 5) return undefined
  if (Array.isArray(v.groups)) return v.groups.filter(isObj)
  for (const child of Object.values(v)) {
    const found = findGroups(child, depth + 1)
    if (found) return found
  }
  return undefined
}

function parseJson(text: string): unknown {
  const t = text.trim()
  try {
    return JSON.parse(t)
  } catch {
    // stream-json처럼 줄마다 JSON이면 groups가 있는 줄을 찾는다
    for (const line of t.split(/\r?\n/).reverse()) {
      try {
        const v = JSON.parse(line)
        if (findGroups(v)) return v
      } catch {
        /* 다음 줄 */
      }
    }
    return undefined
  }
}

function resetMs(v: unknown): number | undefined {
  if (typeof v === 'number' && v > 0) return normalizeResetsAtMs(v)
  if (typeof v === 'string' && v) {
    const ms = Date.parse(v)
    return Number.isNaN(ms) ? undefined : ms
  }
  return undefined
}

/** 그룹 이름에서 표시용 접두사(Gemini Models → Gemini) */
export const shortGroup = (name: string): string => name.replace(/\s*models?$/i, '').trim() || name

/**
 * `agy usage --json` 출력을 UsageInfo로. 버킷마다 한 구간(키는 버킷 id)이다.
 * remaining_fraction(0~1 남은 비율)은 사용률 %로 바꾼다. 그룹이 둘 이상이면 라벨 앞에 그룹 이름을 붙이고, 둘째 그룹부터는 group을 기록해 뒤에 묶어 정렬되게 한다. 읽을 수 있는 버킷이 없으면 undefined.
 */
export function usageFromAgy(stdout: string, now: number): UsageInfo | undefined {
  const groups = findGroups(parseJson(stdout))
  if (!groups) return undefined
  const rows = groups.flatMap((g) => (Array.isArray(g.buckets) ? g.buckets.filter(isObj).map((b) => ({ group: str(g.name) || str(g.id), bucket: b })) : []))
  const out: UsageInfo = {}
  const labels = new Set<string>()
  for (const { group, bucket: b } of rows) {
    if (typeof b.remaining_fraction !== 'number') continue
    const percent = Math.min(100, Math.max(0, (1 - b.remaining_fraction) * 100))
    const win = WINDOWS[str(b.window)]
    const base = win?.label ?? (str(b.name) || str(b.window) || '한도')
    let label = groups.length > 1 && group ? `${shortGroup(group)} ${base}` : base
    if (labels.has(label) && str(b.name)) label = `${label} ${str(b.name)}`
    labels.add(label)
    const key = str(b.id) || `${group}|${str(b.window)}`
    const w: UsageWindow = { status: percent >= 100 ? 'rejected' : 'allowed', utilizationPercent: percent, updatedAt: now, label, ...(win ? { mins: win.mins } : {}) }
    const reset = resetMs(b.reset_time)
    if (reset !== undefined) w.resetsAt = reset
    if (group !== rows[0].group) w.group = group
    out[key] = w
  }
  return Object.keys(out).length > 0 ? out : undefined
}

/**
 * 화면에 보일 Antigravity 사용량을 주 항목(Gemini)과 보조 그룹(그 외 모델 묶음)으로 나눈다.
 * 'Gemini '로 시작하는 구간이 없으면(그룹이 하나뿐 등) 전부 주 항목으로 두고 보조 그룹은 비운다.
 */
export function agySplitUsage<T extends { label: string; window?: Pick<UsageWindow, 'group'> }>(windows: T[]): {
  primary: T[]
  secondary: { group: string; items: T[] }[]
} {
  const prefix = 'Gemini '
  const gemini = windows.filter((w) => w.label.startsWith(prefix))
  if (gemini.length === 0) return { primary: windows, secondary: [] }
  const primary = gemini.map((w) => ({ ...w, label: w.label.slice(prefix.length) }))
  const groups = new Map<string, T[]>()
  for (const w of windows) {
    if (w.label.startsWith(prefix)) continue
    const rawGroup = w.window?.group || w.label.split(' ')[0] || '기타'
    const short = shortGroup(rawGroup)
    const gp = `${short} `
    const label = w.label.startsWith(gp) ? w.label.slice(gp.length) : w.label
    const list = groups.get(short) ?? []
    list.push({ ...w, label })
    groups.set(short, list)
  }
  return { primary, secondary: [...groups.entries()].map(([group, items]) => ({ group, items })) }
}

/** 저장된 사용량에서 가득 찬(아직 안 풀린) 구간 중 가장 늦은 초기화 시각(ms). 없으면 undefined */
export function agyRejectedResetsAt(usage: UsageInfo | undefined, now: number): number | undefined {
  const times = Object.values(usage ?? {})
    .filter((w) => w.status === 'rejected' && (w.resetsAt ?? 0) > now)
    .map((w) => w.resetsAt as number)
  return times.length > 0 ? Math.max(...times) : undefined
}

const LIMIT_MESSAGE = /quota|rate[\s_-]?limit|resource[\s_-]?exhausted|too many requests|usage limit|\b429\b|exceeded your/i

/** 오류 문구가 사용량 한도 도달을 뜻하는지(agy가 한도 전용 코드를 알려 주지 않아 문구로 판정한다) */
export function isAgyLimitMessage(message: string): boolean {
  return LIMIT_MESSAGE.test(message)
}

// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;]*[A-Za-z]/g

/** `agy models` 출력("id<TAB>이름" 줄 목록)을 읽어 계열 단위로 묶는다. 안내 줄(탭이 없는 줄)은 건너뛴다 */
export function parseAgyModels(stdout: string): AntigravityModelInfo[] {
  const out: { id: string; name: string }[] = []
  const seen = new Set<string>()
  for (const raw of stdout.replace(ANSI, '').split(/\r?\n/)) {
    const [id, ...rest] = raw.split('\t')
    const clean = id.trim()
    if (rest.length === 0 || !/^[A-Za-z0-9][\w.:/-]*$/.test(clean) || seen.has(clean)) continue
    seen.add(clean)
    out.push({ id: clean, name: rest.join(' ').trim() || clean })
  }
  return groupAgyModels(out)
}

/** `agy login --status` 출력("Signed in as <email> (Google OAuth).")에서 이메일을 읽는다 */
export function parseAgyEmail(stdout: string): string | undefined {
  return /Signed in as\s+(\S+@\S+?)(?:\s|\(|\.?$)/i.exec(stdout.replace(ANSI, ''))?.[1]
}
