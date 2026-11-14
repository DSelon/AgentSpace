import { earliestReset, pickNextAvailable, type AccountLike } from './accounts'
import { isLimited } from './limits'

export interface LimitFlowInput {
  accounts: AccountLike[]
  /** 방금 한도에 걸린 계정 id (accounts에 이미 limitedUntil이 반영된 상태) */
  limitedId: string
  now: number
  autoSwitch: boolean
}

export type LimitDecision =
  | { type: 'switch'; toId: string }
  | { type: 'wait'; until: number }
  | { type: 'stop' }

/** 한도 도달 직후 무엇을 할지 결정: 자동 전환 → 모두 소진이면 가장 빠른 초기화까지 대기 */
export function decideOnLimit(input: LimitFlowInput): LimitDecision {
  const { accounts, limitedId, now, autoSwitch } = input
  if (autoSwitch) {
    const next = pickNextAvailable(accounts, limitedId, now)
    if (next) return { type: 'switch', toId: next }
    const until = earliestReset(accounts, now)
    return until === undefined ? { type: 'stop' } : { type: 'wait', until }
  }
  const self = accounts.find((a) => a.id === limitedId)
  return self?.limitedUntil !== undefined && isLimited(self, now)
    ? { type: 'wait', until: self.limitedUntil }
    : { type: 'stop' }
}

export type WakeDecision =
  | { type: 'use'; accountId: string }
  | { type: 'wait'; until: number }
  | { type: 'stop' }

/** 대기 시각 도달 후: 현재 계정이 풀렸으면 그대로, 아니면(자동 전환 시) 순서상 다음 가용 계정 */
export function decideOnWake(input: {
  accounts: AccountLike[]
  currentId: string | undefined
  now: number
  autoSwitch: boolean
}): WakeDecision {
  const { accounts, currentId, now, autoSwitch } = input
  const current = accounts.find((a) => a.id === currentId)
  if (current && !isLimited(current, now)) return { type: 'use', accountId: current.id }
  if (autoSwitch) {
    const next = pickNextAvailable(accounts, currentId, now)
    if (next) return { type: 'use', accountId: next }
  }
  const until = earliestReset(autoSwitch ? accounts : current ? [current] : [], now)
  return until === undefined ? { type: 'stop' } : { type: 'wait', until }
}
