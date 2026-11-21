import type { LayoutSetting, PanelSizes } from '../shared/types'

export type PanelEdge = keyof PanelSizes

/** 화면 비율(너비/높이)이 이 값보다 작으면 자동 레이아웃은 세로로 전환한다. */
export const AUTO_VERTICAL_BELOW = 1.2
export const CENTER_MIN = { horizontal: 360, vertical: 320 } as const
export const EDGE_MIN: Record<PanelEdge, number> = { left: 220, right: 220, top: 120, bottom: 120 }
export const EDGE_DEFAULT: Record<PanelEdge, number> = { left: 320, right: 320, top: 360, bottom: 360 }

export function resolveLayout(setting: LayoutSetting, width: number, height: number): 'horizontal' | 'vertical' {
  if (setting !== 'auto') return setting
  return height > 0 && width / height < AUTO_VERTICAL_BELOW ? 'vertical' : 'horizontal'
}

/** 두 가장자리 크기를 전체 길이에 맞춘다. 중앙이 최소 크기를 못 지키면 각자 최소값 위 여유분 비율로 줄인다. */
export function fitSizes(total: number, wants: [number, number], mins: [number, number], centerMin: number): [number, number] {
  const over = wants[0] + wants[1] + centerMin - total
  if (over <= 0) return wants
  const slack = [Math.max(0, wants[0] - mins[0]), Math.max(0, wants[1] - mins[1])]
  const slackSum = slack[0] + slack[1]
  if (slackSum === 0) return mins
  const cut = Math.min(over, slackSum)
  return [Math.floor(wants[0] - (cut * slack[0]) / slackSum), Math.floor(wants[1] - (cut * slack[1]) / slackSum)]
}

/** 한 가장자리를 드래그할 때 허용되는 크기(반대쪽은 현재 크기 유지, 중앙 최소 보장) */
export function clampEdge(edge: PanelEdge, value: number, total: number, other: number, centerMin: number): number {
  const max = Math.max(EDGE_MIN[edge], total - other - centerMin)
  return Math.round(Math.min(max, Math.max(EDGE_MIN[edge], value)))
}
