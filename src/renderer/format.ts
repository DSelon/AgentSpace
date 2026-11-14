import type { Account, AgentStatus } from '../shared/types'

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

/** 파일 디렉토리용 짧은 상대 시간(방금, 5분, 3시간, 2일). 전체 시각은 tooltip에서 보여준다. */
export function formatAgo(ts: number, now: number): string {
  const min = Math.floor((now - ts) / 60_000)
  if (min < 1) return '방금'
  if (min < 60) return `${min}분`
  const hour = Math.floor(min / 60)
  if (hour < 24) return `${hour}시간`
  return `${Math.floor(hour / 24)}일`
}

export const STATUS_LABEL: Record<AgentStatus, string> = {
  idle: '대기',
  running: '작업 중',
  waiting_limit: '한도 대기',
  limited: '한도 도달',
  error: '오류'
}

/** 상단 바 사용량 표시. 퍼센트를 모르면 도달/초기화 시각만 보여준다. */
export function usageText(account: Account, now: number): string {
  const limited = account.limitedUntil !== undefined && account.limitedUntil > now
  const percent = account.usage?.utilizationPercent
  const parts: string[] = []
  if (percent !== undefined) parts.push(`${Math.round(percent)}%`)
  if (limited) parts.push(`한도 도달 · 초기화 ${formatWhen(account.limitedUntil!)}`)
  else if (account.usage?.resetsAt !== undefined && account.usage.resetsAt > now) parts.push(`초기화 ${formatWhen(account.usage.resetsAt)}`)
  return parts.length > 0 ? parts.join(' · ') : '사용량 정보 없음'
}
