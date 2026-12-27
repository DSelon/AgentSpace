import type { AccountLike } from './accounts'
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

/** 한도 도달 직후: 자동 전환이 켜져 있고 계정이 2개 이상이면 번호순 다음 계정(마지막이면 처음)으로 전환한다. 그 외에는 해당 계정 초기화까지 대기 */
export function decideOnLimit(input: LimitFlowInput): LimitDecision {
  const { accounts, limitedId, now, autoSwitch } = input
  const index = accounts.findIndex((a) => a.id === limitedId)
  if (autoSwitch && accounts.length >= 2 && index >= 0) {
    return { type: 'switch', toId: accounts[(index + 1) % accounts.length].id }
  }
  const self = accounts[index]
  return self?.limitedUntil !== undefined && isLimited(self, now)
    ? { type: 'wait', until: self.limitedUntil }
    : { type: 'stop' }
}
