import { describe, expect, it } from 'vitest'
import { ctxTip } from './toolPhase'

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
