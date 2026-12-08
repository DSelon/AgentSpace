export interface View {
  /** 배율(1 = 원래 크기) */
  s: number
  /** 이미지 왼쪽 위 모서리의 화면 좌표(px) */
  x: number
  y: number
}

export const MIN_ZOOM = 0.05
export const MAX_ZOOM = 32

const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n))

/** 이미지 전체가 영역 안에 들어오는 배율(max를 넘게 키우지는 않는다, 기본 1) */
export function fitScale(box: { w: number; h: number }, img: { w: number; h: number }, max = 1): number {
  if (img.w <= 0 || img.h <= 0 || box.w <= 0 || box.h <= 0) return 1
  return Math.min(max, box.w / img.w, box.h / img.h)
}

/** 배율 s로 영역 가운데에 놓은 보기 */
export function centered(box: { w: number; h: number }, img: { w: number; h: number }, s: number): View {
  return { s, x: (box.w - img.w * s) / 2, y: (box.h - img.h * s) / 2 }
}

/** 화면 점(px, py)이 가리키는 이미지 위치를 고정한 채 배율을 factor배 한다 */
export function zoomAt(v: View, factor: number, px: number, py: number): View {
  const s = clamp(v.s * factor, MIN_ZOOM, MAX_ZOOM)
  const k = s / v.s
  return { s, x: px - (px - v.x) * k, y: py - (py - v.y) * k }
}

/** 휠 한 번(deltaY)의 배율 변화: 위로(deltaY<0)는 확대, 아래로는 축소 */
export const wheelFactor = (deltaY: number): number => Math.exp(-deltaY * 0.0015)
