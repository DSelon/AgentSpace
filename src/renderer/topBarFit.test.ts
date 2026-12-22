import { describe, expect, it } from 'vitest'
import { applyFit } from './useFitTopBar'

/** 단계와 이메일 표시에 따라 맞는지 흉내 낸다 */
const run = (fitsAt: (level: number, email: boolean) => boolean): DOMStringMap => {
  const d: DOMStringMap = { email: '' }
  applyFit(d, () => fitsAt(Number(d.fit), d.email !== undefined), false)
  return d
}

describe('applyFit', () => {
  it('넘치지 않으면 아무것도 숨기지 않는다', () => {
    expect(run(() => true)).toEqual({ fit: '0' })
  })
  it('왼쪽을 고정해 맞으면 아무것도 숨기지 않는다(왼쪽만 넘쳐 이메일이 숨던 문제)', () => {
    const d: DOMStringMap = {}
    let pinned = false
    applyFit(d, () => pinned, false, () => (pinned = true))
    expect(d).toEqual({ fit: '0', pin: '' })
  })
  it('구간을 숨긴 단계에서 자리가 남으면 이메일을 되살린다', () => {
    expect(run((level) => level >= 4)).toEqual({ fit: '4', email: '', badge: '' })
  })
  it('2단계 이상에서 자리가 남으면 한도 글자를 되살린다', () => {
    expect(run((level) => level >= 2)).toEqual({ fit: '2', badge: '' })
  })
  it('한도 글자를 되살려 이메일·프로젝트 버튼이 좁아지거나 넘치면 되돌린다', () => {
    const narrowed: DOMStringMap = {}
    applyFit(narrowed, () => Number(narrowed.fit) >= 2, false, undefined, () => [narrowed.badge === undefined ? 100 : 90])
    expect(narrowed).toEqual({ fit: '2' })
    const over: DOMStringMap = {}
    applyFit(over, () => Number(over.fit) >= 2 && over.badge === undefined, false)
    expect(over).toEqual({ fit: '2' })
  })
  it('소수점 오차만큼의 폭 차이는 좁아진 것으로 보지 않는다', () => {
    const d: DOMStringMap = {}
    applyFit(d, () => Number(d.fit) >= 2, false, undefined, () => [d.badge === undefined ? 220 : 219.98])
    expect(d).toEqual({ fit: '2', badge: '' })
  })
  it('되살리면 넘치는 경우에는 아이콘만 남긴다', () => {
    expect(run((level, email) => level >= 5 && !email)).toEqual({ fit: '5', badge: '' })
  })
})
