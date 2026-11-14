import { describe, expect, it } from 'vitest'
import { attributeActor } from './actor'
import { extractToolFilePath, isFileWriteTool } from './fileTools'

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

describe('attributeActor', () => {
  it('실행 중 에이전트 수에 따라 추정', () => {
    expect(attributeActor(['A'])).toBe('A')
    expect(attributeActor(['A', 'B'])).toBe('알 수 없음')
    expect(attributeActor([])).toBe('외부')
  })
})
