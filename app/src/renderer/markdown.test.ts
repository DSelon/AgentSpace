import { beforeAll, describe, expect, it, vi } from 'vitest'

let renderMarkdown: (s: string) => string

beforeAll(async () => {
  // node에는 DOM이 없어 DOMPurify가 정리를 건너뛴다. 여기서는 marked 렌더러의 이스케이프 동작만 확인한다.
  vi.stubGlobal('window', {})
  vi.doMock('dompurify', () => ({ default: () => ({ addHook: () => undefined, sanitize: (s: string) => s }) }))
  ;({ renderMarkdown } = await import('./markdown'))
})

const table = (cell: string): string => `| a | b |
|---|---|
| x | ${cell} |`

describe('표 셀 안 <br>', () => {
  it.each(['<br>', '<br/>', '<br />', '<BR>'])('%s 를 줄바꿈으로 그린다', (br) => {
    const html = renderMarkdown(table(`가${br}나`))
    expect(html).toContain('가<br>나')
    expect(html).not.toContain('&lt;br')
  })
  it('다른 HTML은 이스케이프를 유지한다', () => {
    const html = renderMarkdown(table('<img src=x onerror=alert(1)>'))
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;')
    expect(html).not.toContain('<img')
  })
  it('<br>에 속성을 붙인 것은 이스케이프한다', () => {
    expect(renderMarkdown(table('가<br onclick=x>나'))).toContain('&lt;br onclick=x&gt;')
  })
  it('표 밖 <br>은 기존처럼 글자로 둔다', () => {
    expect(renderMarkdown('가<br>나')).toContain('&lt;br&gt;')
  })
  it('<br> 뒤 셀·행은 영향받지 않는다', () => {
    expect(renderMarkdown(`${table('가<br>나')}
| <script> | z |`)).toContain('&lt;script&gt;')
  })
})
