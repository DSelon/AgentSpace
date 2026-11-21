import { describe, expect, it } from 'vitest'
import { attributeActor } from './actor'
import { extractToolFilePath, extractToolTarget, isFileWriteTool } from './fileTools'

describe('fileTools', () => {
  it('쓰기 도구만 인식', () => {
    expect(isFileWriteTool('Write')).toBe(true)
    expect(isFileWriteTool('Read')).toBe(false)
    expect(isFileWriteTool('toString')).toBe(false)
  })
  it('도구별 경로 필드 추출', () => {
    expect(extractToolFilePath('Edit', { file_path: 'a.ts' })).toBe('a.ts')
    expect(extractToolFilePath('NotebookEdit', { notebook_path: 'n.ipynb' })).toBe('n.ipynb')
    expect(extractToolFilePath('Write', {})).toBeUndefined()
    expect(extractToolFilePath('Write', null)).toBeUndefined()
    expect(extractToolFilePath('Bash', { command: 'rm x' })).toBeUndefined()
  })
})

describe('extractToolTarget', () => {
  it('쓰기 도구는 write', () => {
    expect(extractToolTarget('Write', { file_path: 'a.ts' })).toEqual({ path: 'a.ts', access: 'write', mustBeFile: false })
  })
  it('Read는 file_path, Grep/Glob는 path(파일일 때만 표시하도록 mustBeFile)', () => {
    expect(extractToolTarget('Read', { file_path: 'a.ts' })).toEqual({ path: 'a.ts', access: 'read', mustBeFile: false })
    expect(extractToolTarget('Grep', { pattern: 'x', path: 'src/a.ts' })).toEqual({ path: 'src/a.ts', access: 'read', mustBeFile: true })
    expect(extractToolTarget('Glob', { pattern: '*.ts', path: 'src' })).toEqual({ path: 'src', access: 'read', mustBeFile: true })
  })
  it('경로가 없거나 다른 도구면 undefined', () => {
    expect(extractToolTarget('Grep', { pattern: 'x' })).toBeUndefined()
    expect(extractToolTarget('Read', null)).toBeUndefined()
    expect(extractToolTarget('Bash', { command: 'cat a' })).toBeUndefined()
    expect(extractToolTarget('toString', { path: 'a' })).toBeUndefined()
  })
})

describe('attributeActor', () => {
  it('실행 중 에이전트 수에 따라 추정', () => {
    expect(attributeActor(['A'])).toBe('A')
    expect(attributeActor(['A', 'B'])).toBe('알 수 없음')
    expect(attributeActor([])).toBe('외부')
  })

  it('실행이 끝났어도 방금 도구를 호출한 에이전트는 외부가 아니다', () => {
    expect(attributeActor([], ['A'])).toBe('A')
    expect(attributeActor(['A'], ['A'])).toBe('A')
    expect(attributeActor([], ['A', 'B'])).toBe('알 수 없음')
  })
})
