import type { AccountLike } from './accounts'

/** limitedUntil 시각이 지나 한도 초기화로 기록해야 하는 계정인지 */
export function isResetDue(account: AccountLike, now: number): boolean {
  return account.limitedUntil !== undefined && account.limitedUntil <= now
}

/** 아직 초기화되지 않은 한도 중 가장 빠른 시각(다음 타이머 설정용) */
export function nextResetAt(accounts: AccountLike[], now: number): number | undefined {
  let best: number | undefined
  for (const a of accounts) {
    if (a.limitedUntil === undefined || a.limitedUntil <= now) continue
    if (best === undefined || a.limitedUntil < best) best = a.limitedUntil
  }
  return best
}

/** 초기화 시각이 지난 계정을 한 번만 돌려주고 한도 상태를 해제한다(재호출 시 중복 보고 없음). */
export function releaseDue<T extends AccountLike>(accounts: T[], now: number, onRelease: (a: T) => void): T[] {
  const released: T[] = []
  for (const a of accounts) {
    if (!isResetDue(a, now)) continue
    a.limitedUntil = undefined
    released.push(a)
    onRelease(a)
  }
  return released
}
