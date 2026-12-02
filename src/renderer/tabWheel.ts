export interface ScrollBox {
  scrollLeft: number
  scrollWidth: number
  clientWidth: number
}
export interface WheelLike {
  deltaX: number
  deltaY: number
  /** 0: 픽셀, 1: 줄, 2: 쪽 */
  deltaMode: number
}

const LINE_PX = 40

/**
 * 탭 줄 위의 마우스 휠(세로)을 좌우 스크롤로 바꾼다. 바뀐 scrollLeft를 돌려주고,
 * 기본 동작을 그대로 둬야 하면(넘치지 않음, 가로 휠·터치패드 가로 이동, 이미 끝까지 감, 변화 없음) undefined.
 */
export function wheelToScrollLeft(box: ScrollBox, e: WheelLike): number | undefined {
  const max = box.scrollWidth - box.clientWidth
  if (max <= 0) return undefined
  if (e.deltaY === 0 || Math.abs(e.deltaX) >= Math.abs(e.deltaY)) return undefined
  const delta = e.deltaMode === 1 ? e.deltaY * LINE_PX : e.deltaMode === 2 ? e.deltaY * box.clientWidth : e.deltaY
  const next = Math.min(max, Math.max(0, box.scrollLeft + delta))
  return next === box.scrollLeft ? undefined : next
}
