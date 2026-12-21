import { describe, expect, it } from 'vitest'
import { applyOrder, dragOrder, orderStrings } from './agentOrder'

describe('applyOrder', () => {
  it('주어진 순서로 정렬하고 없는 항목은 뒤에 둔다', () => {
    const items = [{ id: 'a' }, { id: 'b' }, { id: 'c' }]
    expect(applyOrder(items, ['c', 'a']).map((i) => i.id)).toEqual(['c', 'a', 'b'])
    expect(applyOrder(items, ['x', 'b']).map((i) => i.id)).toEqual(['b', 'a', 'c'])
  })
})

describe('orderStrings(프로젝트 순서 변경)', () => {
  it('주어진 순서로 정렬한다', () => {
    expect(orderStrings(['a', 'b', 'c'], ['c', 'a', 'b'])).toEqual(['c', 'a', 'b'])
  })
  it('목록에 없는 경로와 중복은 무시하고, 빠진 프로젝트는 원래 순서대로 뒤에 보존한다', () => {
    expect(orderStrings(['a', 'b', 'c', 'd'], ['c', 'x', 'c', 'a'])).toEqual(['c', 'a', 'b', 'd'])
    expect(orderStrings(['a', 'b'], [])).toEqual(['a', 'b'])
    expect(orderStrings([], ['a'])).toEqual([])
  })
  it('저장 파일에 반영되어 다시 불러와도 유지된다', async () => {
    const fs = await import('node:fs')
    const os = await import('node:os')
    const path = await import('node:path')
    const { Store } = await import('../main/store')
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'as-proj-')), 'state.json')
    const a = new Store(file)
    a.data.projects = ['p1', 'p2', 'p3']
    a.data.projects = orderStrings(a.data.projects, ['p3', 'p1', 'p2'])
    a.flush()
    expect(new Store(file).data.projects).toEqual(['p3', 'p1', 'p2'])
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
