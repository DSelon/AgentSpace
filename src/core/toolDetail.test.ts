import { describe, expect, it } from 'vitest'
import { compactInput, diffLines, formatInput, toolDiff } from './toolDetail'

describe('diffLines', () => {
  it('바뀐 줄만 +/−로, 나머지는 ctx', () => {
    expect(diffLines('a\nb\nc', 'a\nB\nc')).toEqual([
      { type: 'ctx', text: 'a' },
      { type: 'del', text: 'b' },
      { type: 'add', text: 'B' },
      { type: 'ctx', text: 'c' }
    ])
  })
  it('빈 old는 전부 추가', () => {
    expect(diffLines('', 'x\ny')).toEqual([{ type: 'add', text: 'x' }, { type: 'add', text: 'y' }])
  })
  it('중간 삽입·삭제', () => {
    const d = diffLines('1\n2\n3\n4', '1\n3\n4\n5')
    expect(d.filter((l) => l.type === 'del')).toEqual([{ type: 'del', text: '2' }])
    expect(d.filter((l) => l.type === 'add')).toEqual([{ type: 'add', text: '5' }])
  })
})

describe('toolDiff', () => {
  it('Edit', () => {
    expect(toolDiff('Edit', { file_path: 'a', old_string: 'x', new_string: 'y' })).toEqual([{ type: 'del', text: 'x' }, { type: 'add', text: 'y' }])
  })
  it('MultiEdit는 편집을 이어 붙임', () => {
    expect(toolDiff('MultiEdit', { edits: [{ old_string: 'a', new_string: 'b' }, { old_string: 'c', new_string: 'd' }] })).toHaveLength(4)
  })
  it('Write/NotebookEdit는 내용 전체 추가', () => {
    expect(toolDiff('Write', { file_path: 'a', content: 'x' })).toEqual([{ type: 'add', text: 'x' }])
    expect(toolDiff('NotebookEdit', { new_source: 'y' })).toEqual([{ type: 'add', text: 'y' }])
  })
  it('해당 없으면 undefined', () => {
    expect(toolDiff('Bash', { command: 'ls' })).toBeUndefined()
    expect(toolDiff('Edit', { old_string: 'x' })).toBeUndefined()
    expect(toolDiff('Edit', undefined)).toBeUndefined()
  })
})

describe('formatInput / compactInput', () => {
  it('들여쓴 JSON', () => {
    expect(formatInput({ a: 1 })).toBe('{\n  "a": 1\n}')
    expect(formatInput(undefined)).toBe('')
  })
  it('긴 문자열만 자른다', () => {
    const c = compactInput({ a: 'x'.repeat(7000), b: ['y'], n: 1 }) as { a: string; b: string[]; n: number }
    expect(c.a.length).toBe(6001)
    expect(c.b).toEqual(['y'])
    expect(c.n).toBe(1)
  })
})
