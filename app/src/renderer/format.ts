import type { AgentStatus } from '../shared/types'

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

/** 표시용 상태 3분류: 휴식 중=적색(idle·한도 대기/도달·오류), 작업 중=녹색(running), 대기 중=황색(running 중 권한 승인·질문 응답 대기). 데이터 모델 AgentStatus는 그대로 둔다. */
export type StatusTone = 'rest' | 'work' | 'wait'

const STATUS_LABEL: Record<StatusTone, string> = { rest: '휴식 중', work: '작업 중', wait: '대기 중' }

export function statusView(status: AgentStatus, awaiting?: boolean): { tone: StatusTone; label: string } {
  const tone: StatusTone = status !== 'running' ? 'rest' : awaiting ? 'wait' : 'work'
  return { tone, label: STATUS_LABEL[tone] }
}

/** 모델 ID(claude-opus-4-5-…)를 목록의 모델 이름(Opus)으로. 모르는 모델은 ID 그대로 */
export function modelLabel(model: string | undefined, choices: readonly string[]): string {
  if (!model) return '—'
  const hit = choices.find((c) => model.toLowerCase().includes(c))
  return hit ? hit[0].toUpperCase() + hit.slice(1) : model
}
