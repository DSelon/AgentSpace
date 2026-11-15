import { describe, expect, it } from 'vitest'
import { clampEdge, fitSizes, resolveLayout } from './panelSizes'

describe('panelSizes', () => {
  it('자동 레이아웃: 가로로 넓으면 가로, 정사각에 가깝거나 세로로 길면 세로', () => {
    expect(resolveLayout('auto', 1384, 861)).toBe('horizontal')
    expect(resolveLayout('auto', 960, 600)).toBe('horizontal')
    expect(resolveLayout('auto', 1000, 900)).toBe('vertical')
    expect(resolveLayout('auto', 700, 1000)).toBe('vertical')
    expect(resolveLayout('vertical', 2000, 500)).toBe('vertical')
  })
  it('fitSizes: 여유가 있으면 그대로, 모자라면 최소값 위 여유분 비율로 줄인다', () => {
    expect(fitSizes(1000, [270, 320], [200, 220], 360)).toEqual([270, 320])
    expect(fitSizes(562, [256, 180], [120, 96], 280)).toEqual([161, 121])
    expect(fitSizes(300, [256, 180], [120, 96], 280)).toEqual([120, 96])
  })
  it('clampEdge: 최소/최대(중앙 최소 보장) 범위로 제한', () => {
    expect(clampEdge('left', 50, 1384, 320, 360)).toBe(200)
    expect(clampEdge('left', 2000, 1384, 320, 360)).toBe(704)
  })
})
