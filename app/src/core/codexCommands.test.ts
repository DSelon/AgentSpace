import { describe, expect, it } from 'vitest'
import { codexCommandList, isBuiltinCommand, parseSlash } from './codexCommands'

describe('parseSlash', () => {
  it('이름과 인자를 나눈다', () => {
    expect(parseSlash('/compact')).toEqual({ name: 'compact', arg: '' })
    expect(parseSlash('  /model gpt-5  ')).toEqual({ name: 'model', arg: 'gpt-5' })
    expect(parseSlash('/imagegen 고양이 그려줘\n두 줄')).toEqual({ name: 'imagegen', arg: '고양이 그려줘\n두 줄' })
  })
  it('슬래시로 시작하지 않거나 경로면 명령이 아니다', () => {
    expect(parseSlash('안녕 /compact')).toBeUndefined()
    expect(parseSlash('/')).toBeUndefined()
    expect(parseSlash('/usr/bin/ls')).toBeUndefined()
  })
})

describe('codexCommandList', () => {
  it('내장 명령 뒤에 스킬을 붙이고, 같은 이름은 내장 명령이 우선한다', () => {
    const list = codexCommandList([{ name: 'imagegen', description: '이미지 생성\n자세히', path: 'p' }, { name: 'clear', description: 'x', path: 'q' }])
    expect(list.map((c) => c.name)).toEqual(['clear', 'compact', 'model', 'imagegen'])
    expect(list[3].description).toBe('이미지 생성')
    expect(isBuiltinCommand('compact')).toBe(true)
    expect(isBuiltinCommand('imagegen')).toBe(false)
  })
})
