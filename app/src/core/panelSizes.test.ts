import { describe, expect, it } from 'vitest'
import { CENTER_MIN, clampEdge, EDGE_DEFAULT, EDGE_MIN, fitSizes, resolveLayout } from './panelSizes'

describe('panelSizes', () => {
  it('자동 레이아웃: 가로로 넓으면 가로, 정사각에 가깝거나 세로로 길면 세로', () => {
    expect(resolveLayout('auto', 1384, 861)).toBe('horizontal')
    expect(resolveLayout('auto', 960, 600)).toBe('horizontal')
    expect(resolveLayout('auto', 1000, 900)).toBe('vertical')
    expect(resolveLayout('auto', 700, 1000)).toBe('vertical')
    expect(resolveLayout('vertical', 2000, 500)).toBe('vertical')
  })
  it('fitSizes: 여유가 있으면 그대로, 모자라면 최소값 위 여유분 비율로 줄인다', () => {
    expect(fitSizes(1000, [320, 320], [220, 220], 360)).toEqual([320, 320])
    expect(fitSizes(562, [256, 180], [120, 96], 280)).toEqual([160, 121])
    expect(fitSizes(300, [256, 180], [120, 96], 280)).toEqual([120, 96])
  })
  it('세로 기본값(상·하 동일 360)은 낮은 창에서도 중앙 최소 높이를 지킨다', () => {
    const fit = (total: number): [number, number] => fitSizes(total, [EDGE_DEFAULT.top, EDGE_DEFAULT.bottom], [EDGE_MIN.top, EDGE_MIN.bottom], CENTER_MIN.vertical)
    expect(fit(940)).toEqual([310, 310])
    expect(fit(823)).toEqual([251, 251]) // 기본 창(1400x900) 본문 높이
    expect(fit(562)).toEqual([121, 121]) // 최소 창(960x600) 본문 높이
    for (const total of [562, 700, 823]) expect(total - fit(total)[0] - fit(total)[1]).toBeGreaterThanOrEqual(CENTER_MIN.vertical)
  })
  it('clampEdge: 최소/최대(중앙 최소 보장) 범위로 제한', () => {
    expect(clampEdge('left', 50, 1384, 320, 360)).toBe(220)
    expect(clampEdge('left', 2000, 1384, 320, 360)).toBe(704)
  })
})
