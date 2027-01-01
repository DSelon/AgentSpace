import { describe, expect, it } from 'vitest'
import { initials, isLatin, pickedSwatch } from './avatar'

describe('initials', () => {
  it('앞 2글자, 첫 글자만 대문자', () => {
    expect(initials('worker')).toBe('Wo')
    expect(initials('Agent 1')).toBe('Ag')
    expect(initials('김철수')).toBe('김철')
    expect(initials('a')).toBe('A')
    expect(initials('😀😀x')).toBe('😀😀')
  })
  it('라틴 문자·숫자만 한글 크기로 키울 글자로 본다', () => {
    expect(['W', 'o', 'é', '1', '0'].map(isLatin)).toEqual([true, true, true, true, true])
    expect(['가', 'ㄱ', '😀', '_', ' ', '漢'].map(isLatin)).toEqual([false, false, false, false, false, false])
  })
})

describe('pickedSwatch', () => {
  it('미지정(한 번도 안 바꿈·기본값으로 되돌림)이면 기본 견본, 프리셋이면 그 견본', () => {
    expect(pickedSwatch(undefined)).toBe('default')
    expect(pickedSwatch('red')).toBe('red')
    expect(pickedSwatch('gray')).toBe('gray')
  })
  it('프리셋에 없는 값은 배지가 기본색으로 보이므로 기본 견본', () => {
    expect(pickedSwatch('#ff0000')).toBe('default')
  })
})
