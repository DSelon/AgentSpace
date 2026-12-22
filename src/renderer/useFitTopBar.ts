import { useCallback, useEffect, useLayoutEffect, type RefObject } from 'react'

/** 단계: 1 초기화 시각, 2 게이지 막대와 한도 배지 글자, 3 이메일(아이콘만), 4 한도에 가까운 두 구간만, 5 가장 가까운 한 구간만 (styles.css의 data-fit) */
const MAX_LEVEL = 5
/** 이보다 좁게 잘린 이메일은 읽을 수 없다고 본다(px) */
const EMAIL_MIN = 56

/** emails: 보이는 이메일이 읽을 만큼 넓은지도 본다 */
function fits(header: HTMLElement, emails: boolean): boolean {
  const boxes = header.querySelectorAll<HTMLElement>('.top-left, .top-right, .account-btn, .acct')
  if ([header, ...boxes].some((el) => el.scrollWidth > el.clientWidth)) return false
  if (!emails) return true
  return [...header.querySelectorAll<HTMLElement>('.acct .ellipsis')].every((el) => el.offsetParent === null || el.clientWidth >= Math.min(el.scrollWidth, EMAIL_MIN))
}

/**
 * 왼쪽이 내용보다 좁아지지 않게 고정한다. 왼쪽만 몇 px 넘쳐 오른쪽에 자리가 남는데도 이메일·게이지가 숨는 것을 막는다.
 * 최소 폭은 프로젝트 버튼을 90px까지 줄였을 때의 내용 폭이다.
 */
function pinLeft(left: HTMLElement): void {
  left.style.flex = '0 0 0px'
  const min = left.scrollWidth
  left.style.flex = ''
  left.style.minWidth = `${min}px`
}

/**
 * 넘치지 않을 때까지 단계를 올린다. 구간까지 숨긴 단계(4·5)에서 자리가 남으면 이메일을 되살린다(data-email).
 * 아무것도 숨기지 않은 모습이 넘치면 먼저 pin으로 왼쪽을 고정해 보고(data-pin), 그래도 넘칠 때 단계를 올린다.
 * 2단계 이상이면 이어서 한도 배지 글자를 되살린다(data-badge). 넘치거나 widths(보이는 이메일·프로젝트 버튼 폭)가 하나라도 좁아지면 되돌린다.
 * check(emails)는 지금 모습이 맞는지 본다. emails이면 이메일이 읽히는 폭인지도 확인한다.
 */
export function applyFit(dataset: DOMStringMap, check: (emails: boolean) => boolean, strictEmails: boolean, pin?: () => void, widths: () => number[] = () => []): void {
  let level = 0
  delete dataset.email
  delete dataset.pin
  delete dataset.badge
  dataset.fit = '0'
  if (check(strictEmails)) return
  if (pin) {
    dataset.pin = ''
    pin()
  }
  while (level < MAX_LEVEL && !check(strictEmails)) dataset.fit = String(++level)
  if (level >= 4) {
    dataset.email = ''
    if (!check(true)) delete dataset.email
  }
  if (level < 2) return
  const before = widths()
  dataset.badge = ''
  if (!check(strictEmails || dataset.email !== undefined) || widths().some((w, i) => w < before[i] - 0.1)) delete dataset.badge // 0.1px 이하는 소수점 오차
}

/** 상단 바가 넘치거나 (계정 셋에서) 이메일이 읽을 수 없게 눌릴 때만 덜 중요한 것부터 단계적으로 숨긴다. 넉넉하면 아무것도 바꾸지 않는다 */
export function useFitTopBar(ref: RefObject<HTMLElement | null>): void {
  const fit = useCallback(() => {
    const header = ref.current
    if (!header) return
    // 계정 둘까지는 실제 넘침만 본다(이메일이 잘려도 기존 모습 유지). 셋이면 이메일이 읽히는지도 본다
    const three = header.querySelectorAll('.acct').length >= 3
    const left = header.querySelector<HTMLElement>('.top-left')!
    left.style.minWidth = ''
    applyFit(header.dataset, (emails) => fits(header, emails), three, three ? undefined : () => pinLeft(left), () =>
      [...header.querySelectorAll<HTMLElement>('.acct .ellipsis, .project-btn')].map((el) => el.getBoundingClientRect().width)
    )
  }, [ref])
  useLayoutEffect(fit)
  useEffect(() => {
    window.addEventListener('resize', fit)
    void document.fonts?.ready.then(fit)
    return () => window.removeEventListener('resize', fit)
  }, [fit])
}
