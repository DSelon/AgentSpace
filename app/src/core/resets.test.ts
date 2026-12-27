import { describe, expect, it } from 'vitest'
import { isResetDue, nextResetAt, releaseDue } from './resets'

describe('resets', () => {
  it('isResetDue: 시각이 지났을 때만', () => {
    expect(isResetDue({ id: 'A' }, 100)).toBe(false)
    expect(isResetDue({ id: 'A', limitedUntil: 101 }, 100)).toBe(false)
    expect(isResetDue({ id: 'A', limitedUntil: 100 }, 100)).toBe(true)
  })
  it('nextResetAt: 미래 시각 중 최소', () => {
    expect(nextResetAt([{ id: 'A', limitedUntil: 50 }, { id: 'B', limitedUntil: 300 }, { id: 'C', limitedUntil: 200 }], 100)).toBe(200)
    expect(nextResetAt([{ id: 'A' }], 100)).toBeUndefined()
  })
  it('releaseDue: 지난 계정만 해제하고 콜백은 계정당 한 번, 재호출 시 중복 없음', () => {
    const accounts = [{ id: 'A', limitedUntil: 50 }, { id: 'B', limitedUntil: 300 }]
    const seen: string[] = []
    expect(releaseDue(accounts, 100, (a) => seen.push(a.id)).map((a) => a.id)).toEqual(['A'])
    expect(accounts[0].limitedUntil).toBeUndefined()
    expect(accounts[1].limitedUntil).toBe(300)
    expect(releaseDue(accounts, 100, (a) => seen.push(a.id))).toEqual([])
    expect(seen).toEqual(['A'])
  })
  it('앱 시작 시 이미 지난 시각은 즉시 해제 대상', () => {
    const released = releaseDue([{ id: 'A', limitedUntil: 1 }], Date.now(), () => {})
    expect(released).toHaveLength(1)
  })
})
