import type { Account, ActivityKind, AgentStatus, UsageWindow } from '../shared/types'
import type { IconName } from './components/Icons'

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

/** 계정의 표시 이름: 이메일, 못 얻었으면 계정 이름 */
export function accountLabel(account: Account): string {
  return account.email ?? account.name
}

export interface UsageView {
  /** '42%' 또는 '--' */
  percent: string
  /** 0~100, 값이 없으면 undefined */
  value?: number
  /** 초기화 시각('HH:MM', 오늘이 아니면 날짜 포함) 또는 '--' */
  reset: string
  /** 마지막 갱신 시각 설명(tooltip용) */
  updated: string
}

/**
 * 한 구간의 표시값. 값이 없으면 '--'. 초기화 시각이 이미 지났으면 그 사이 값이 바뀌었을 수 있어 사용률은 '--'로 둔다.
 */
export function usageView(w: UsageWindow | undefined, now: number): UsageView {
  if (!w) return { percent: '--', reset: '--', updated: '아직 받은 정보 없음' }
  const stale = w.resetsAt !== undefined && w.resetsAt <= now
  const value = !stale && w.utilizationPercent !== undefined ? Math.round(w.utilizationPercent) : undefined
  return {
    percent: value === undefined ? '--' : `${value}%`,
    value,
    reset: w.resetsAt === undefined ? '--' : formatWhen(w.resetsAt),
    updated: `갱신 ${formatWhen(w.updatedAt)}`
  }
}

/** 'claude-sonnet-4-5-20250929' → 'Sonnet 4.5'. 모르는 형태는 그대로 */
export function formatModel(model: string): string {
  const m = /^claude-([a-z]+)-(\d+(?:-\d+)?)(?:-\d{8})?(\[.*\])?$/i.exec(model)
  if (!m) return model.replace(/^claude-/, '')
  return `${m[1][0].toUpperCase()}${m[1].slice(1)} ${m[2].replace('-', '.')}${m[3] ?? ''}`
}

/** 모델 칩 표시: 사용자가 고른 별칭('opus' → 'Opus'), 없으면 실행에서 확인한 모델, 둘 다 없으면 '기본' */
export function modelLabel(setting: string | undefined, observed: string | undefined): string {
  if (setting) return setting[0].toUpperCase() + setting.slice(1)
  return observed ? formatModel(observed) : '기본'
}

/** 추론 강도 칩 표시: 고른 값, 없으면 실행에서 확인한 값, 둘 다 없으면 '기본' */
export function effortLabel(setting: string | undefined, observed: string | undefined): string {
  return setting ?? observed ?? '기본'
}

/** 활동 로그 6개 이벤트 유형(요구사항 문서의 기록 대상 순서) */
export const LOG_KINDS: { kind: ActivityKind; label: string; icon: IconName }[] = [
  { kind: 'limit_reached', label: '한도 도달', icon: 'alert' },
  { kind: 'limit_reset', label: '한도 초기화', icon: 'refresh' },
  { kind: 'account_switch', label: '계정 전환', icon: 'swap' },
  { kind: 'file_created', label: '파일 생성', icon: 'filePlus' },
  { kind: 'file_modified', label: '파일 수정', icon: 'pencil' },
  { kind: 'file_removed', label: '파일 제거', icon: 'trash' }
]
