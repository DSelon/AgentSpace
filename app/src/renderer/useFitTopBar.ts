import { useCallback, useEffect, useLayoutEffect, type RefObject } from 'react'

/** 단계: 1 초기화 시각, 2 게이지 막대, 3 한도에 가까운 두 구간만, 4 가장 가까운 한 구간만 (styles/topbar.css의 data-fit) */
const MAX_LEVEL = 4

function fits(header: HTMLElement): boolean {
  return ![header, ...header.querySelectorAll<HTMLElement>('.top-left, .top-right')].some((el) => el.scrollWidth > el.clientWidth)
}

/**
 * 왼쪽이 내용보다 좁아지지 않게 고정한다. 왼쪽만 몇 px 넘쳐 오른쪽에 자리가 남는데도 게이지가 숨는 것을 막는다.
 * 최소 폭은 프로젝트 버튼을 90px까지 줄였을 때의 내용 폭이다.
 */
function pinLeft(left: HTMLElement): void {
  left.style.flex = '0 0 0px'
  const min = left.scrollWidth
  left.style.flex = ''
  left.style.minWidth = `${min}px`
}

/** 넘치지 않을 때까지 단계를 올린다. 아무것도 숨기지 않은 모습이 넘치면 먼저 pin으로 왼쪽을 고정해 보고(data-pin), 그래도 넘칠 때 단계를 올린다 */
export function applyFit(dataset: DOMStringMap, check: () => boolean, pin?: () => void): void {
  let level = 0
  delete dataset.pin
  dataset.fit = '0'
  if (check()) return
  if (pin) {
    dataset.pin = ''
    pin()
  }
  while (level < MAX_LEVEL && !check()) dataset.fit = String(++level)
}

/** 상단 바가 넘칠 때만 덜 중요한 것부터 단계적으로 숨긴다. 넉넉하면 아무것도 바꾸지 않는다 */
export function useFitTopBar(ref: RefObject<HTMLElement | null>): void {
  const fit = useCallback(() => {
    const header = ref.current
    if (!header) return
    const left = header.querySelector<HTMLElement>('.top-left')!
    left.style.minWidth = ''
    applyFit(header.dataset, () => fits(header), () => pinLeft(left))
  }, [ref])
  useLayoutEffect(fit)
  useEffect(() => {
    window.addEventListener('resize', fit)
    void document.fonts?.ready.then(fit)
    return () => window.removeEventListener('resize', fit)
  }, [fit])
}
