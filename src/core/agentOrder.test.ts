import { describe, expect, it } from 'vitest'
import { applyOrder, dragOrder } from './agentOrder'

describe('applyOrder', () => {
  it('주어진 순서로 정렬하고 없는 항목은 뒤에 둔다', () => {
    const items = [{ id: 'a' }, { id: 'b' }, { id: 'c' }]
    expect(applyOrder(items, ['c', 'a']).map((i) => i.id)).toEqual(['c', 'a', 'b'])
    expect(applyOrder(items, ['x', 'b']).map((i) => i.id)).toEqual(['b', 'a', 'c'])
  })
})

describe('dragOrder', () => {
  const mids = new Map([['a', 10], ['b', 50], ['c', 90]])
  it('y 위치에 따라 끌던 항목이 자리를 옮긴다', () => {
    expect(dragOrder(['a', 'b', 'c'], 'a', mids, 95)).toEqual(['b', 'c', 'a'])
    expect(dragOrder(['a', 'b', 'c'], 'c', mids, 0)).toEqual(['c', 'a', 'b'])
    expect(dragOrder(['a', 'b', 'c'], 'b', mids, 50)).toEqual(['a', 'b', 'c'])
  })
})
