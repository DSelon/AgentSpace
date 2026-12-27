import { describe, expect, it } from 'vitest'
import { centered, fitScale, MAX_ZOOM, wheelFactor, zoomAt } from './imageZoom'

describe('imageZoom', () => {
  it('맞춤 배율은 영역에 들어오게 줄이고 작은 이미지는 키우지 않는다', () => {
    expect(fitScale({ w: 400, h: 300 }, { w: 800, h: 300 })).toBe(0.5)
    expect(fitScale({ w: 400, h: 300 }, { w: 100, h: 50 })).toBe(1)
  })
  it('맞춤 배율 상한을 지정하면 작은 이미지를 그만큼까지 키운다', () => {
    expect(fitScale({ w: 400, h: 300 }, { w: 100, h: 50 }, 2)).toBe(2)
    expect(fitScale({ w: 400, h: 300 }, { w: 1600, h: 100 }, 2)).toBe(0.25)
  })
  it('가운데 배치', () => expect(centered({ w: 400, h: 300 }, { w: 200, h: 100 }, 1)).toEqual({ s: 1, x: 100, y: 100 }))
  it('커서 아래 이미지 지점이 확대 뒤에도 그대로다', () => {
    const v = { s: 1, x: 50, y: 20 }
    const z = zoomAt(v, 2, 150, 70)
    expect((150 - z.x) / z.s).toBeCloseTo((150 - v.x) / v.s)
    expect((70 - z.y) / z.s).toBeCloseTo((70 - v.y) / v.s)
  })
  it('배율은 한도를 넘지 않는다', () => expect(zoomAt({ s: MAX_ZOOM, x: 0, y: 0 }, 2, 0, 0).s).toBe(MAX_ZOOM))
  it('휠 Up(deltaY<0)은 확대, Down은 축소', () => {
    expect(wheelFactor(-100)).toBeGreaterThan(1)
    expect(wheelFactor(100)).toBeLessThan(1)
    expect(zoomAt({ s: 1, x: 0, y: 0 }, wheelFactor(100), 10, 10).s).toBeLessThan(1)
  })
})
