import { describe, expect, it } from 'vitest'
import { frontmatterHtml, splitFrontmatter } from './frontmatter'

describe('splitFrontmatter', () => {
  it('맨 앞 블록의 key: value와 본문을 나눈다', () => {
    expect(splitFrontmatter('---\nname: worker\ndescription: 작업 서브에이전트.\n---\n\n# 제목\n')).toEqual({
      fields: [['name', 'worker'], ['description', '작업 서브에이전트.']],
      body: '\n# 제목\n'
    })
  })
  it('CRLF와 BOM, 따옴표 값을 처리한다', () => {
    expect(splitFrontmatter('﻿---\r\ntitle: "a: b"\r\nx: \'y\'\r\n---\r\nbody')).toEqual({
      fields: [['title', 'a: b'], ['x', 'y']],
      body: 'body'
    })
  })
  it('맨 앞이 아니거나 닫는 줄이 없으면 대상이 아니다', () => {
    expect(splitFrontmatter('\n---\nname: a\n---\n')).toBeUndefined()
    expect(splitFrontmatter('---\nname: a\n')).toBeUndefined()
  })
  it('단순 key: value가 아닌 줄이 있으면 원래대로 둔다', () => {
    expect(splitFrontmatter('---\ntags:\n  - a\n---\n')).toBeUndefined()
    expect(splitFrontmatter('---\n---\n')).toBeUndefined()
  })
})

describe('frontmatterHtml', () => {
  it('키 첫 글자를 대문자로 하고 값의 HTML은 이스케이프한다', () => {
    expect(frontmatterHtml([['title', '<img src=x onerror=alert(1)>']])).toBe(
      '<dl class="md-frontmatter"><dt>Title</dt><dd>&lt;img src=x onerror=alert(1)&gt;</dd></dl>\n'
    )
  })
})
