import { describe, expect, it } from 'vitest'
import { visibleLines, type FoldRange } from './fold'

describe('visibleLines', () => {
  const folds = new Map<number, FoldRange>([
    [1, { start: 1, end: 6 }],
    [2, { start: 2, end: 4 }]
  ])
  it('접지 않으면 전부 보인다', () => {
    expect(visibleLines(8, folds, new Set())).toEqual([0, 1, 2, 3, 4, 5, 6, 7])
  })
  it('접으면 시작 줄만 남는다(닫는 줄은 시작 줄에 붙는다)', () => {
    expect(visibleLines(8, folds, new Set([1]))).toEqual([0, 1, 7])
  })
  it('안쪽 접기는 바깥이 펼쳐졌을 때만 영향', () => {
    expect(visibleLines(8, folds, new Set([2]))).toEqual([0, 1, 2, 5, 6, 7])
  })
  it('접었다 펼치면 원래대로', () => {
    const f = new Set([1])
    f.delete(1)
    expect(visibleLines(8, folds, f)).toHaveLength(8)
  })
})
