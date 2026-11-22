/** 맨 아래에서 이 거리(px) 안이면 맨 아래를 보고 있는 것으로 본다 */
const STICK_GAP = 40

/**
 * 채팅 scroll 이벤트 뒤의 '새 내용 따라가기' 여부. 맨 아래 근처면 따라가고, 위로 올렸을 때만 멈춘다.
 * 내용이 늘어난 뒤 늦게 온 scroll 이벤트(거리는 멀어도 위로 올리지 않음)는 지금 값을 그대로 둔다. lastTop: 직전 scroll 이벤트의 scrollTop
 */
export function nextStick(el: { scrollHeight: number; scrollTop: number; clientHeight: number }, lastTop: number, stick: boolean): boolean {
  if (el.scrollHeight - el.scrollTop - el.clientHeight <= STICK_GAP) return true
  if (el.scrollTop < lastTop) return false
  return stick
}

/**
 * 질문을 넘긴 뒤 카드 하단이 채팅 스크롤 영역(아래 안쪽 여백 제외) 밖이면 하단이 보일 만큼 내릴 양(scrollTop에 더할 값).
 * 카드 상단이 영역 위 끝을 넘어가지 않게 제한한다. 0이면 스크롤하지 않는다. card·box: getBoundingClientRect, padBottom: 영역의 padding-bottom(px)
 */
export function cardScrollDelta(card: { top: number; bottom: number }, box: { top: number; bottom: number }, padBottom: number): number {
  const down = card.bottom - (box.bottom - padBottom)
  return down > 0 ? Math.max(0, Math.min(down, card.top - box.top)) : 0
}
