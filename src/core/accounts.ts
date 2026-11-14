import { isLimited } from './limits'

export interface AccountLike {
  id: string
  limitedUntil?: number
}

/** 등록 순서대로 현재 계정 다음부터 한 바퀴 돌며 한도에 걸리지 않은 첫 계정. 현재 계정은 제외. */
export function pickNextAvailable(accounts: AccountLike[], currentId: string | undefined, now: number): string | undefined {
  if (accounts.length === 0) return undefined
  const start = accounts.findIndex((a) => a.id === currentId)
  for (let step = 1; step <= accounts.length; step++) {
    const candidate = accounts[(start + step + accounts.length) % accounts.length]
    if (candidate.id === currentId) continue
    if (!isLimited(candidate, now)) return candidate.id
  }
  return undefined
}

/** 한도 중인 계정들 가운데 가장 빠른 초기화 시각 */
export function earliestReset(accounts: AccountLike[], now: number): number | undefined {
  let best: number | undefined
  for (const a of accounts) {
    if (!isLimited(a, now) || a.limitedUntil === undefined) continue
    if (best === undefined || a.limitedUntil < best) best = a.limitedUntil
  }
  return best
}
