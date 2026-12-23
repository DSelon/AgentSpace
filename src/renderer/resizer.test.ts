import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const css = ['layout', 'agents', 'chat', 'composer'].map((f) => readFileSync(new URL(`./styles/${f}.css`, import.meta.url), 'utf8')).join('\n')

describe('위아래 배치 크기 조정 핸들', () => {
  it('.row(flex·아래 여백 10px)와 클래스가 겹쳐도 6px 높이를 유지한다', () => {
    const rule = /\.resizer\.row \{([^}]*)\}/.exec(css)?.[1] ?? ''
    expect(rule).toMatch(/height: 6px/)
    expect(rule).toMatch(/padding: 0[;\s]/)
  })
  it('스타일에 색상 값을 직접 쓰지 않고 스킬 문구는 theme.css 토큰만 쓴다', () => {
    const skill = css.split('\n').filter((l) => l.includes('.skill-text')).join('\n')
    expect(skill).toMatch(/var\(--skill/)
    expect(skill).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i)
  })
})

describe('입력란 스킬 색 미러', () => {
  const mirror = /\.composer-mirror \{([^}]*)\}/.exec(css)?.[1] ?? ''
  const textarea = /\.composer textarea \{([^}]*)\}/.exec(css)?.[1] ?? ''
  it('font: inherit 뒤에 line-height를 둬 줄 높이가 textarea와 같다', () => {
    expect(mirror.indexOf('font: inherit')).toBeGreaterThanOrEqual(0)
    expect(mirror.indexOf('line-height: 1.4')).toBeGreaterThan(mirror.indexOf('font: inherit'))
    expect(textarea).toMatch(/line-height: 1\.4/)
  })
  it('여백·줄바꿈·스크롤 방식이 textarea와 같다', () => {
    expect(mirror).toMatch(/padding: 6px 4px/)
    expect(textarea).toMatch(/padding: 6px 4px/)
    expect(mirror).toMatch(/margin: 2px 0/)
    expect(mirror).toMatch(/overflow-y: auto/)
    expect(mirror).toMatch(/overflow-wrap: break-word/)
  })
})

describe('에이전트 이름 굵기', () => {
  it('.agent-name은 600으로 둔다(500은 Segoe UI Semibold와 맑은 고딕 Regular로 갈라져 한글만 가늘어 보임)', () => {
    const rule = /\.agent-name \{([^}]*)\}/.exec(css)?.[1] ?? ''
    expect(rule).toMatch(/font-weight: 600/)
  })
})
