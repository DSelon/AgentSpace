import type { MouseEvent } from 'react'

/** 왼쪽 패널에서 열려 있는 팝업 하나(에이전트 목록과 로그가 함께 쓴다: 하나를 열면 다른 것은 닫힌다). id는 에이전트 id, filter면 로그의 열 */
export interface Pop {
  kind: 'model' | 'effort' | 'filter' | 'color'
  id: string
  rect: DOMRect
}

export interface PopState {
  pop: Pop | undefined
  /** 누른 버튼 아래에 연다. 같은 것을 다시 누르면 닫는다 */
  open(e: MouseEvent<HTMLElement>, kind: Pop['kind'], id: string): void
  close(): void
}
