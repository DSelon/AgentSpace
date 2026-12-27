import { describe, expect, it } from 'vitest'
import { listSelectedId, tabPickChanged, treeActiveRel, visibleActiveRel } from './treeActive'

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

describe('listSelectedId', () => {
  it('대화 탭이 보이면 선택 에이전트(서브 포함)를 표시한다', () => {
    expect(listSelectedId('chat', 'a1')).toBe('a1')
    expect(listSelectedId('chat', 'sub1')).toBe('sub1')
  })
  it('파일 탭이 보이면 표시하지 않는다', () => {
    expect(listSelectedId('file', 'a1')).toBeUndefined()
  })
  it('같은 선택값으로 대화 탭에 돌아오면 복원된다', () => {
    expect(listSelectedId('file', 'a1')).toBeUndefined()
    expect(listSelectedId('chat', 'a1')).toBe('a1')
  })
  it('보이는 탭이 없으면 표시하지 않는다', () => {
    expect(listSelectedId(undefined, 'a1')).toBeUndefined()
  })
})

describe('tabPickChanged', () => {
  it('파일 탭을 다시 고르면(횟수가 늘면) 디렉토리 선택을 풀어야 한다', () => {
    expect(tabPickChanged(0, 1)).toBe(true)
    expect(tabPickChanged(3, 4)).toBe(true)
  })
  it('탭을 고르지 않았으면 선택을 유지한다', () => {
    expect(tabPickChanged(2, 2)).toBe(false)
  })
})
