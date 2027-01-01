import { sameActor, sameAgent } from '../core/actor'
import { AVATAR_COLORS, type Actor, type ActivityEntry, type ActivityKind, type AgentMeta, type AgentStatus, type Provider, type SubagentMeta, type UsageInfo, type UsageWindow } from '../shared/types'
import { agyShownUsage } from '../core/antigravityUsage'
import { isUnconfirmed, orderedUsage } from '../core/limits'
import type { IconName } from './components/Icons'
import { accountLabel } from '../core/accountLabel'

export { accountLabel }

const pad = (n: number): string => String(n).padStart(2, '0')

export function formatTime(ts: number): string {
  const d = new Date(ts)
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

/** 오늘이 아니면 날짜도 붙인다 */
export function formatWhen(ts: number): string {
  const d = new Date(ts)
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`
  return new Date().toDateString() === d.toDateString() ? hm : `${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${hm}`
}

/** 초기화 시각: now로부터 24시간 이하(정확히 24시간 포함)이거나 이미 지났으면 HH:MM, 24시간 초과면 MM/DD */
export function formatReset(ts: number, now: number): string {
  const d = new Date(ts)
  return ts - now <= 86_400_000 ? `${pad(d.getHours())}:${pad(d.getMinutes())}` : `${pad(d.getMonth() + 1)}/${pad(d.getDate())}`
}

/** 파일 디렉토리용 짧은 상대 시간(방금, 5분, 3시간, 2일). 전체 시각은 tooltip에서 보여준다. */
export function formatAgo(ts: number, now: number): string {
  const min = Math.floor((now - ts) / 60_000)
  if (min < 1) return '방금'
  if (min < 60) return `${min}분`
  const hour = Math.floor(min / 60)
  if (hour < 24) return `${hour}시간`
  return `${Math.floor(hour / 24)}일`
}


const SIZE_UNITS = ['B', 'KB', 'MB', 'GB']

/** 파일 용량(1024 기준). 소수 1자리(.0은 생략)이며, 반올림해 1024가 되면 다음 단위로 올린다 */
export function formatSize(bytes: number): string {
  const round = (n: number): number => Math.round(n * 10) / 10
  let value = bytes
  let unit = 0
  while (unit < SIZE_UNITS.length - 1 && round(value) >= 1024) {
    value /= 1024
    unit++
  }
  return `${round(value)}${SIZE_UNITS[unit]}`
}

/** 이름 앞 2글자(코드포인트 기준). 첫 글자는 대문자로(한글 등은 그대로) */
export function initials(name: string): string {
  const [first = '', second = ''] = Array.from(name.trim())
  return first.toUpperCase() + second
}

/** 배지에서 한글과 같은 높이로 키울 글자: 라틴 문자·숫자(Segoe UI로 그려져 맑은 고딕 한글보다 작다) */
export function isLatin(ch: string): boolean {
  return /^[\p{Script=Latin}0-9]$/u.test(ch)
}

/** 배지 색 한 줄(글자색·배경색)에서 선택 표시할 견본: 프리셋이면 그 id, 미지정이거나 프리셋에 없으면(배지가 기본색으로 보임) 'default' */
export function pickedSwatch(value: string | undefined): (typeof AVATAR_COLORS)[number] | 'default' {
  return AVATAR_COLORS.find((c) => c === value) ?? 'default'
}

/** 표시용 상태 3분류: 휴식 중=적색(idle·한도 대기/도달·오류), 작업 중=녹색(running), 대기 중=황색(running 중 권한 승인·질문 응답 대기). 데이터 모델 AgentStatus는 그대로 둔다. */
export type StatusTone = 'rest' | 'work' | 'wait'

const STATUS_LABEL: Record<StatusTone, string> = { rest: '휴식 중', work: '작업 중', wait: '대기 중' }

export function statusView(status: AgentStatus, awaiting?: boolean): { tone: StatusTone; label: string } {
  const tone: StatusTone = status !== 'running' ? 'rest' : awaiting ? 'wait' : 'work'
  return { tone, label: STATUS_LABEL[tone] }
}


export interface UsageView {
  /** '42%', 값이 없으면 빈 문자열 */
  percent: string
  /** 0~100, 값이 없으면 undefined */
  value?: number
  /** 초기화 시각('HH:MM'(24시간 이내) 또는 'MM/DD'), 값이 없으면 빈 문자열 */
  reset: string
  /** 마지막 갱신 시각 설명(tooltip용) */
  updated: string
  /** 마지막으로 받은 뒤의 조회가 실패해 지금 값인지 알 수 없다 */
  unconfirmed?: boolean
}

/** 화면(상단 바·계정 팝업)에 보일 사용량 구간. 제공자별로 보일 구간과 이름은 여기서만 정한다 */
export function shownUsage(provider: Provider, usage: UsageInfo | undefined): ReturnType<typeof orderedUsage> {
  const all = orderedUsage(usage)
  return provider === 'antigravity' ? agyShownUsage(all) : all
}

/** 사용률에 따른 색 단계 클래스(70% 이상 ' mid', 90% 이상 ' high') */
export function levelClass(value: number | undefined): string {
  if (value === undefined) return ''
  return value >= 90 ? ' high' : value >= 70 ? ' mid' : ''
}

/**
 * 한 구간의 표시값. 값이 없는 칸은 빈 문자열(자리표시 문자 없이 칸만 남긴다). 초기화 시각이 이미 지났으면 새 구간이 시작된 것이므로 0%로 보이고,
 * 새 초기화 시각은 다음 조회로 채운다(지나는 즉시 다시 조회한다). 그 조회가 실패했으면(failedAt) 확인하지 못한 것이라 지난 구간은 값을 비운다.
 */
export function usageView(w: UsageWindow | undefined, now: number, failedAt?: number): UsageView {
  if (!w) return { percent: '', reset: '', updated: '아직 받은 정보 없음' }
  const stale = w.resetsAt !== undefined && w.resetsAt <= now
  const unconfirmed = isUnconfirmed(w, failedAt)
  const value = stale ? (unconfirmed ? undefined : 0) : w.utilizationPercent !== undefined ? Math.round(w.utilizationPercent) : undefined
  return {
    percent: value === undefined ? '' : `${value}%`,
    value,
    reset: stale || w.resetsAt === undefined ? '' : formatReset(w.resetsAt, now),
    updated: unconfirmed ? `조회 실패 · 마지막 확인 ${formatWhen(w.updatedAt)}` : `갱신 ${formatWhen(w.updatedAt)}`,
    ...(unconfirmed ? { unconfirmed } : {})
  }
}

/** 구독 만료 표시의 툴팁 */
export function blockedTitle(at: number): string {
  return `구독을 사용할 수 없습니다. 요금제가 끝났거나 결제가 밀렸을 때입니다. 확인 ${formatWhen(at)}`
}

/** 받은 구간이 하나도 없는데 조회가 실패했을 때의 툴팁 */
export function failedTitle(at: number): string {
  return `사용량을 조회하지 못했습니다. 마지막 시도 ${formatWhen(at)}`
}

/** 활동 로그 이벤트 유형(요구사항 문서의 기록 대상 순서, 폴더 생성·제거는 뒤에 붙인다) */
export const LOG_KINDS: { kind: ActivityKind; label: string; icon: IconName }[] = [
  { kind: 'limit_reached', label: '한도 도달', icon: 'alert' },
  { kind: 'limit_reset', label: '한도 초기화', icon: 'refresh' },
  { kind: 'account_switch', label: '계정 전환', icon: 'swap' },
  { kind: 'file_created', label: '파일 생성', icon: 'filePlus' },
  { kind: 'file_modified', label: '파일 수정', icon: 'pencil' },
  { kind: 'file_removed', label: '파일 제거', icon: 'trash' },
  { kind: 'folder_created', label: '폴더 생성', icon: 'folderPlus' },
  { kind: 'folder_removed', label: '폴더 제거', icon: 'trash' }
]

/** 로그 목록 한 줄에 보이는 글. 유형은 아이콘이 나타내므로 '계정 전환: ' 같은 머리말은 줄여 좁은 칸에서 잘리지 않게 한다. */
export function logText(entry: Pick<ActivityEntry, 'kind' | 'text'>): string {
  return entry.text.replace(/^(계정 전환|사용량 한도 (도달|초기화)):\s*/, '')
}

/** 초상화 색·아이콘을 찾는 데 필요한 에이전트 정보 */
export type AvatarAgent = Pick<AgentMeta, 'id' | 'name' | 'provider' | 'avatarFg' | 'avatarBg'>

/**
 * 기록의 작업 주체(서브에이전트는 부모)에 해당하는 초상화 색과 제공자.
 * id가 있으면 id로만 찾는다(목록에 없으면 삭제된 에이전트: 같은 이름의 다른 에이전트 것을 빌리지 않는다).
 * id가 없으면 이름으로 찾되, 같은 이름의 에이전트들이 서로 다른 값은 알 수 없으므로 비운다.
 */
export function avatarLook(agents: AvatarAgent[], actor: Actor): { fg?: string; bg?: string; provider?: Provider } {
  const found = agents.filter((a) => sameAgent({ agentName: a.name, agentId: a.id }, actor))
  const first = found[0]
  if (!first) return {}
  const sameColors = found.every((a) => a.avatarFg === first.avatarFg && a.avatarBg === first.avatarBg)
  return {
    ...(sameColors ? { fg: first.avatarFg, bg: first.avatarBg } : {}),
    ...(found.every((a) => a.provider === first.provider) ? { provider: first.provider } : {})
  }
}

/** 로그 필터: 비어 있는 조건은 전체. from/to는 ms epoch(양 끝 포함) */
export interface LogFilter {
  kinds: ActivityKind[]
  agents: Actor[]
  from?: number
  to?: number
}

export const EMPTY_LOG_FILTER: LogFilter = { kinds: [], agents: [] }

/** 필터에서 고른 주체의 이름을 지금 이름으로(고른 뒤 이름이 바뀌었을 수 있다. id 없는 옛 로그는 이름으로 찾는다) */
export function withCurrentNames(selected: Actor[], agents: { id: string; name: string }[]): Actor[] {
  return selected.map((s) => ({ ...s, agentName: agents.find((a) => a.id === s.agentId)?.name ?? s.agentName }))
}

export function filterLogs(logs: ActivityEntry[], f: LogFilter): ActivityEntry[] {
  return logs.filter(
    (l) =>
      (f.kinds.length === 0 || f.kinds.includes(l.kind)) &&
      (f.agents.length === 0 || f.agents.some((a) => sameActor(a, l))) &&
      (f.from === undefined || l.ts >= f.from) &&
      (f.to === undefined || l.ts <= f.to)
  )
}

/** 에이전트 필터에 둘 선택지: 에이전트마다 그 아래에, 로그에 기록된 그 서브에이전트들(이미 끝났거나 지워진 서브도 기록 기준) */
export function logActorOptions(agents: { id: string; name: string }[], logs: Pick<ActivityEntry, 'agentName' | 'agentId' | 'sub'>[]): Actor[] {
  return agents.flatMap((a) => {
    const self: Actor = { agentName: a.name, agentId: a.id }
    const subs = [...new Set(logs.filter((l) => l.sub !== undefined && sameAgent(self, l)).map((l) => l.sub!))]
    return [self, ...subs.map((sub) => ({ ...self, sub }))]
  })
}

/** 적용 중인 필터 조건 개수(시각은 시작·종료 중 하나라도 있으면 1) */
export function activeFilterCount(f: LogFilter): number {
  return (f.kinds.length > 0 ? 1 : 0) + (f.agents.length > 0 ? 1 : 0) + (f.from !== undefined || f.to !== undefined ? 1 : 0)
}

/** 입력창이 '/명령'을 입력하는 중이면 그 접두어(슬래시 제외), 아니면 undefined */
export function slashQuery(text: string): string | undefined {
  const m = /^\/(\S*)$/.exec(text)
  return m ? m[1] : undefined
}

/** 글 맨 앞의 스킬 문구(예 `/work`)와 나머지. 슬래시 뒤 이름이 공백·끝으로 끝날 때만 스킬로 본다(경로 `/usr/bin`은 아님) */
export function splitSkill(text: string): { skill: string; rest: string } {
  const m = /^\/[\w][\w:-]*(?=\s|$)/.exec(text)
  return m ? { skill: m[0], rest: text.slice(m[0].length) } : { skill: '', rest: text }
}

/** 접두어로 시작하는 명령을 앞에, 이름에 포함하는 명령을 뒤에 */
export function matchCommands<T extends { name: string }>(list: T[], q: string): T[] {
  const lower = q.toLowerCase()
  const starts = list.filter((c) => c.name.toLowerCase().startsWith(lower))
  const rest = list.filter((c) => !c.name.toLowerCase().startsWith(lower) && c.name.toLowerCase().includes(lower))
  return [...starts, ...rest]
}

/** 서브에이전트를 부모 아래에 이어 붙인 순서(깊이 우선)와 깊이. 부모를 모르는(목록에 없는) 것은 최상위로 본다 */
export function subagentTree(list: SubagentMeta[]): { sub: SubagentMeta; depth: number }[] {
  const ids = new Set(list.map((s) => s.id))
  const out: { sub: SubagentMeta; depth: number }[] = []
  const seen = new Set<string>()
  const walk = (parent: string | undefined, depth: number): void => {
    for (const sub of list) {
      const isChild = parent === undefined ? !sub.parentId || !ids.has(sub.parentId) : sub.parentId === parent
      if (!isChild || seen.has(sub.id)) continue
      seen.add(sub.id)
      out.push({ sub, depth })
      walk(sub.id, depth + 1)
    }
  }
  walk(undefined, 0)
  return out
}

/** 서브에이전트 표시 이름: subagent_type 우선, 없으면 설명. 목록과 대화 탭이 같은 규칙을 쓴다. */
export function subagentName(s: Pick<SubagentMeta, 'type' | 'description'>): string {
  return s.type || s.description || '서브에이전트'
}

/** 서브에이전트를 대화 탭용 AgentMeta로. 초상화 색은 부모(최상위) 에이전트를 따른다 */
export function subAsAgent(s: SubagentMeta, parent: AgentMeta): AgentMeta & { parent: string } {
  return {
    id: s.id,
    parent: parent.id,
    name: subagentName(s),
    provider: s.provider ?? parent.provider,
    subagents: [],
    status: s.status === 'running' ? 'running' : s.status === 'failed' ? 'error' : 'idle',
    modelSetting: '',
    effortSetting: '',
    permissionSetting: '',
    avatarFg: parent.avatarFg,
    avatarBg: parent.avatarBg
  }
}

/** 트리 표시용: 이 행(i) 아래에서 깊이 level의 다음 형제가 이어지는지(연결선을 계속 그릴지) */
export function hasLaterSibling(rows: { depth: number }[], i: number, level: number): boolean {
  for (let j = i + 1; j < rows.length; j++) {
    if (rows[j].depth < level) return false
    if (rows[j].depth === level) return true
  }
  return false
}

/** 모델 ID(claude-opus-4-5-…)를 목록의 모델 이름(Opus)으로. 모르는 모델은 ID 그대로 */
export function modelLabel(model: string | undefined, choices: readonly string[]): string {
  if (!model) return '—'
  const hit = choices.find((c) => model.toLowerCase().includes(c))
  return hit ? hit[0].toUpperCase() + hit.slice(1) : model
}
