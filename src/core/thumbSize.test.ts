import { describe, expect, it } from 'vitest'
import { FULL_SIZE, needsFull, scaledSize, THUMB_SIZE, zoomSrc } from './thumbSize'

describe('scaledSize', () => {
  it('긴 변을 max로 줄이고 비율을 유지한다', () => {
    expect(scaledSize(3200, 2000, THUMB_SIZE)).toEqual({ w: 480, h: 300 })
    expect(scaledSize(1000, 4000, FULL_SIZE)).toEqual({ w: 400, h: 1600 })
  })
  it('작은 이미지는 키우지 않는다', () => {
    expect(scaledSize(300, 190, THUMB_SIZE)).toEqual({ w: 300, h: 190 })
  })
  it('아주 얇은 이미지도 1px 이상', () => {
    expect(scaledSize(10000, 1, 480).h).toBe(1)
  })
})

describe('needsFull', () => {
  it('축소본보다 클 때만 큰 사본을 둔다', () => {
    expect(needsFull(480, 300)).toBe(false)
    expect(needsFull(481, 100)).toBe(true)
  })
})

describe('zoomSrc', () => {
  it('큰 사본이 있으면 그것을 연다', () => {
    expect(zoomSrc(['t0', 't1'], ['', 'f1'], 1)).toBe('f1')
  })
  it('큰 사본이 없으면(옛 대화·빈 칸) 축소본을 연다', () => {
    expect(zoomSrc(['t0', 't1'], undefined, 0)).toBe('t0')
    expect(zoomSrc(['t0', 't1'], ['', 'f1'], 0)).toBe('t0')
  })
})
