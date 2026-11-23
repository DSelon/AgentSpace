import { describe, expect, it } from 'vitest'
import { treeActiveRel } from './treeActive'

describe('treeActiveRel', () => {
  it('파일 탭이 보이면 활성 파일을 표시한다', () => {
    expect(treeActiveRel('file', 'a.ts')).toBe('a.ts')
  })
  it('대화 탭(에이전트·서브에이전트)이 보이면 표시하지 않는다', () => {
    expect(treeActiveRel('chat', 'a.ts')).toBeUndefined()
  })
  it('보이는 탭이 없으면 표시하지 않는다', () => {
    expect(treeActiveRel(undefined, 'a.ts')).toBeUndefined()
  })
})
