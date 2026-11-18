import { describe, expect, it } from 'vitest'
import { ctxTip, toolPhase } from './toolPhase'

describe('toolPhase', () => {
  it('도구 이름별 문구', () => {
    expect(toolPhase('Read')).toBe('파일 읽는 중')
    expect(toolPhase('Glob')).toBe('파일 검색 중')
    expect(toolPhase('Grep')).toBe('파일 검색 중')
    expect(toolPhase('Bash')).toBe('명령 실행 중')
    expect(toolPhase('Edit')).toBe('파일 수정 중')
    expect(toolPhase('Write')).toBe('파일 수정 중')
  })
  it('그 외·MCP·없음은 작업 중', () => {
    expect(toolPhase('mcp__x__y')).toBe('작업 중')
    expect(toolPhase(undefined)).toBe('작업 중')
  })
})

describe('ctxTip', () => {
  it('최대값이 있으면 토큰을 보인다', () => {
    const t = ctxTip(42, 200000)
    expect(t).toContain('42%')
    expect(t).toContain('사용 84,000 / 최대 200,000 토큰')
    expect(t).toContain('80%')
    expect(t).toContain('90%')
  })
  it('최대값이 없으면 토큰 줄이 없다', () => {
    expect(ctxTip(42)).not.toContain('토큰')
  })
})
