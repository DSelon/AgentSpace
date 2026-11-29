/** 말풍선 축소본의 긴 변(px) */
export const THUMB_SIZE = 480
/** 확대 보기용 큰 사본의 긴 변(px). 저장 용량을 위해 원본이 아니라 이 크기로 줄인다 */
export const FULL_SIZE = 1600

/** 긴 변이 max를 넘지 않도록 줄인 크기. 이미 작으면 원래 크기 그대로(확대하지 않는다) */
export function scaledSize(w: number, h: number, max: number): { w: number; h: number } {
  const k = Math.min(1, max / Math.max(w, h))
  return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)) }
}

/** 확대 보기용 큰 사본이 말풍선 축소본보다 더 자세한 경우에만 따로 둘 가치가 있다 */
export function needsFull(w: number, h: number): boolean {
  return Math.max(w, h) > THUMB_SIZE
}

/** 확대 보기에 쓸 주소: 큰 사본이 있으면 그것, 없으면(옛 저장 대화·작은 이미지) 말풍선 축소본 */
export function zoomSrc(images: string[], fulls: string[] | undefined, index: number): string {
  return fulls?.[index] || images[index]
}
