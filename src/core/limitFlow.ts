import { pickNextAvailable, type AccountLike } from './accounts'
import { isLimited } from './limits'

export interface LimitFlowInput {
  accounts: AccountLike[]
  /** 방금 한도에 걸린 계정 id (accounts에 이미 limitedUntil이 반영된 상태) */
  limitedId: string
  now: number
  autoSwitch: boolean
  /** 이번 한도 에피소드에서 이미 한 번 전환했는지 */
  switchedOnce: boolean
}

export type LimitDecision =
  | { type: 'switch'; toId: string }
  | { type: 'wait'; until: number }
  | { type: 'stop' }

/** 한도 도달 직후: 자동 전환은 에이전트당 1회(다음 가용 계정). 그 외에는 해당 계정 초기화까지 대기 */
export function decideOnLimit(input: LimitFlowInput): LimitDecision {
  const { accounts, limitedId, now, autoSwitch, switchedOnce } = input
  if (autoSwitch && !switchedOnce) {
    const next = pickNextAvailable(accounts, limitedId, now)
    if (next) return { type: 'switch', toId: next }
  }
  const self = accounts.find((a) => a.id === limitedId)
  return self?.limitedUntil !== undefined && isLimited(self, now)
    ? { type: 'wait', until: self.limitedUntil }
    : { type: 'stop' }
}
