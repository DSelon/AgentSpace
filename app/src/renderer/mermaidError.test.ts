import { describe, expect, it } from 'vitest'
import { mermaidLoadError } from './mermaidError'

describe('mermaidLoadError', () => {
  it('지연 로드 청크가 사라진 경우 재시작을 안내한다', () => {
    const e = new TypeError('Failed to fetch dynamically imported module: file:///x/assets/mermaid.core-AAA.js')
    expect(mermaidLoadError(e)).toBe('다이어그램 모듈을 불러오지 못했습니다. 앱을 다시 시작해 주세요.')
    expect(mermaidLoadError(new TypeError('Importing a module script failed.'))).toContain('다시 시작')
  })
  it('그 밖의 오류는 첫 줄만 보여준다', () => {
    expect(mermaidLoadError(new Error('boom\nstack'))).toBe('다이어그램을 그리지 못했습니다: boom')
    expect(mermaidLoadError('문자열 오류')).toBe('다이어그램을 그리지 못했습니다: 문자열 오류')
  })
})
