import { describe, expect, it } from 'vitest'
import { treeActiveRel, visibleActiveRel } from './treeActive'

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

describe('visibleActiveRel', () => {
  it('폴더·빈 곳 클릭으로 해제되면 열린 파일의 선택 표시를 숨긴다', () => {
    expect(visibleActiveRel('a.ts', true)).toBeUndefined()
  })
  it('해제하지 않았으면 그대로 표시한다', () => {
    expect(visibleActiveRel('a.ts', false)).toBe('a.ts')
  })
})
