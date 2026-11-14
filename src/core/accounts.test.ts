import { describe, expect, it } from 'vitest'
import { earliestReset, pickNextAvailable } from './accounts'

const now = 1000
const A = { id: 'A' }
const B = { id: 'B' }
const C = { id: 'C' }

describe('pickNextAvailable', () => {
  it('등록 순서대로 현재 다음 계정', () => {
    expect(pickNextAvailable([A, B, C], 'A', now)).toBe('B')
    expect(pickNextAvailable([A, B, C], 'B', now)).toBe('C')
  })
  it('끝에서는 처음으로 돌아간다', () => {
    expect(pickNextAvailable([A, B, C], 'C', now)).toBe('A')
  })
  it('한도 중인 계정은 건너뛴다', () => {
    expect(pickNextAvailable([A, { id: 'B', limitedUntil: 2000 }, C], 'A', now)).toBe('C')
  })
  it('초기화 시각이 지난 계정은 사용 가능', () => {
    expect(pickNextAvailable([A, { id: 'B', limitedUntil: 900 }], 'A', now)).toBe('B')
  })
  it('다른 가용 계정이 없으면 undefined (계정 1개 포함)', () => {
    expect(pickNextAvailable([A], 'A', now)).toBeUndefined()
    expect(pickNextAvailable([A, { id: 'B', limitedUntil: 2000 }], 'A', now)).toBeUndefined()
    expect(pickNextAvailable([], undefined, now)).toBeUndefined()
  })
  it('현재 계정이 목록에 없으면 처음부터', () => {
    expect(pickNextAvailable([A, B], undefined, now)).toBe('A')
  })
})

describe('earliestReset', () => {
  it('한도 중인 계정 중 가장 빠른 시각', () => {
    expect(earliestReset([{ id: 'A', limitedUntil: 5000 }, { id: 'B', limitedUntil: 3000 }], now)).toBe(3000)
  })
  it('한도 중인 계정이 없으면 undefined', () => {
    expect(earliestReset([A, { id: 'B', limitedUntil: 500 }], now)).toBeUndefined()
  })
})
