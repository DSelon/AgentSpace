import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

describe('에이전트 행 끌기', () => {
  it('끄는 동안 글자가 선택되지 않도록 행에 user-select: none이 있다', () => {
    const css = readFileSync(new URL('./styles/agents.css', import.meta.url), 'utf8')
    expect(css).toMatch(/^\.agent \{ user-select: none; \}/m)
    expect(css).toMatch(/^\.agent input \{ user-select: text; \}/m)
  })
})
