import { describe, expect, it } from 'vitest'
import { movedPath, topLevel, underPath } from './paths'

describe('프로젝트 상대 경로 계산', () => {
  it('자신과 아래 경로만 포함하고 이름이 앞부분만 같은 것은 뺀다', () => {
    expect(underPath('a', 'a')).toBe(true)
    expect(underPath('a/b', 'a')).toBe(true)
    expect(underPath('ab', 'a')).toBe(false)
  })
  it('바뀐 폴더 아래의 경로를 새 위치로 옮긴다', () => {
    expect(movedPath('a/b.txt', 'a', 'c/a')).toBe('c/a/b.txt')
    expect(movedPath('ab', 'a', 'c')).toBe('ab')
  })
  it('다른 선택 항목의 하위는 뺀다', () => {
    expect(topLevel(['a/b', 'a', 'c'])).toEqual(['a', 'c'])
  })
})
