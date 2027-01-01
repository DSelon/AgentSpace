/**
 * 누른 뒤의 이동·종료를 window에서 받는다(포인터 캡처에 기대지 않아, 창 밖으로 나가거나 DOM 노드가 이동해 캡처가 풀려도 끝까지 따라간다).
 * 놓거나 취소되면 리스너를 모두 떼고 end를 한 번 부른다.
 */
export function trackPointer(move: (e: PointerEvent) => void, end: (e: PointerEvent) => void): void {
  const up = (e: PointerEvent): void => {
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', up)
    window.removeEventListener('pointercancel', up)
    end(e)
  }
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', up)
  window.addEventListener('pointercancel', up)
}
