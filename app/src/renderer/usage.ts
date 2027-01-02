import { agySplitUsage } from '../core/antigravityUsage'
import { isUnconfirmed, orderedUsage } from '../core/limits'
import type { Account, Provider, UsageInfo, UsageWindow } from '../shared/types'
import { formatReset, formatWhen } from './format'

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

/** 화면(상단 바·계정 팝업)에 보일 주 사용량 구간. 제공자별로 보일 구간과 이름은 여기서만 정한다 */
export function shownUsage(provider: Provider, usage: UsageInfo | undefined): ReturnType<typeof orderedUsage> {
  const all = orderedUsage(usage)
  return provider === 'antigravity' ? agySplitUsage(all).primary : all
}

/** 주 구간 아래 보조로 보일 모델 묶음(Antigravity의 Claude·GPT 등). Gemini 그룹이 없거나 다른 제공자면 빈 목록 */
export function secondaryUsage(provider: Provider, usage: UsageInfo | undefined): ReturnType<typeof agySplitUsage<ReturnType<typeof orderedUsage>[number]>>['secondary'] {
  if (provider !== 'antigravity') return []
  return agySplitUsage(orderedUsage(usage)).secondary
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

/** 게이지 대신 보일 계정 상태(상단 바·계정 팝업 공용). 구독 만료는 받아 둔 구간이 있어도, 조회 실패는 받은 구간이 하나도 없을 때만 */
export function usageProblem(account: Pick<Account, 'subscriptionBlockedAt' | 'usageFailedAt'>, windowCount: number): { kind: 'blocked' | 'failed'; label: string; title: string } | undefined {
  const { subscriptionBlockedAt: blocked, usageFailedAt: failed } = account
  if (blocked !== undefined) return { kind: 'blocked', label: '구독 만료', title: `구독을 사용할 수 없습니다. 요금제가 끝났거나 결제가 밀렸을 때입니다. 확인 ${formatWhen(blocked)}` }
  if (windowCount === 0 && failed !== undefined) return { kind: 'failed', label: '조회 실패', title: `사용량을 조회하지 못했습니다. 마지막 시도 ${formatWhen(failed)}` }
  return undefined
}
