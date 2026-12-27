/** 확대 보기 바깥(배경) 클릭으로 닫을지 판정한다. 누른 곳과 뗀 곳이 모두 배경 자체일 때만 닫아, 안쪽 드래그가 배경에서 끝나도 닫히지 않는다. */
export function closesOnBackdrop(pressedOnBackdrop: boolean, target: unknown, backdrop: unknown): boolean {
  return pressedOnBackdrop && target === backdrop
}

/** 이미지 버튼의 키보드 조작(Enter·Space)으로 열지 판정한다. */
export function opensOnKey(key: string): boolean {
  return key === 'Enter' || key === ' '
}
