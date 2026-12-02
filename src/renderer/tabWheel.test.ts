import { describe, expect, it } from 'vitest'
import { wheelToScrollLeft } from './tabWheel'

const box = (scrollLeft: number, scrollWidth = 1000, clientWidth = 400) => ({ scrollLeft, scrollWidth, clientWidth })
const wheel = (deltaY: number, deltaX = 0, deltaMode = 0) => ({ deltaX, deltaY, deltaMode })

describe('wheelToScrollLeft', () => {
  it('휠 아래로(deltaY>0)는 오른쪽, 위로는 왼쪽으로 스크롤한다', () => {
    expect(wheelToScrollLeft(box(100), wheel(100))).toBe(200)
    expect(wheelToScrollLeft(box(100), wheel(-60))).toBe(40)
  })
  it('넘치지 않으면 기본 동작을 유지한다', () => {
    expect(wheelToScrollLeft(box(0, 400, 400), wheel(100))).toBeUndefined()
  })
  it('양 끝을 넘지 않는다', () => {
    expect(wheelToScrollLeft(box(550), wheel(300))).toBe(600)
    expect(wheelToScrollLeft(box(30), wheel(-300))).toBe(0)
  })
  it('이미 끝이면 기본 동작을 유지한다', () => {
    expect(wheelToScrollLeft(box(600), wheel(100))).toBeUndefined()
    expect(wheelToScrollLeft(box(0), wheel(-100))).toBeUndefined()
  })
  it('가로 위주 이동(터치패드)은 건드리지 않는다', () => {
    expect(wheelToScrollLeft(box(100), wheel(10, 50))).toBeUndefined()
    expect(wheelToScrollLeft(box(100), wheel(0, 50))).toBeUndefined()
  })
  it('줄·쪽 단위 휠도 변환한다', () => {
    expect(wheelToScrollLeft(box(0), wheel(3, 0, 1))).toBe(120)
    expect(wheelToScrollLeft(box(0), wheel(1, 0, 2))).toBe(400)
  })
})
