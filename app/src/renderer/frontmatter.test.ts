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
  it('블록 목록(들여쓰기 유무 무관)은 배열이 된다', () => {
    expect(splitFrontmatter('---\nname: planner\nskills:\n  - graphify\n  - "ego-browser"\nnext: x\n---\nb')).toEqual({
      fields: [['name', 'planner'], ['skills', ['graphify', 'ego-browser']], ['next', 'x']],
      body: 'b'
    })
    expect(splitFrontmatter('---\ntags:\n- a\n- b\n---\n')?.fields).toEqual([['tags', ['a', 'b']]])
  })
  it('인라인 배열을 처리한다', () => {
    expect(splitFrontmatter('---\ntools: [Read, "Grep", \'Bash\']\nnone: []\n---\n')?.fields).toEqual([
      ['tools', ['Read', 'Grep', 'Bash']],
      ['none', []]
    ])
  })
  it('여러 줄 값은 한 값으로 묶는다', () => {
    expect(splitFrontmatter('---\ndescription: 첫 줄\n  둘째 줄\nk: v\n---\n')?.fields).toEqual([['description', '첫 줄 둘째 줄'], ['k', 'v']])
    expect(splitFrontmatter('---\nd: |\n  a\n  b\nk: v\n---\n')?.fields).toEqual([['d', 'a\nb'], ['k', 'v']])
    expect(splitFrontmatter('---\nd: >\n  a\n  b\nk: v\n---\n')?.fields).toEqual([['d', 'a b'], ['k', 'v']])
    expect(splitFrontmatter('---\nd:\n  a\n  b\n---\n')?.fields).toEqual([['d', 'a b']])
  })
  it('값이 비어 있으면 빈 문자열이다', () => {
    expect(splitFrontmatter('---\nname:\nk: v\n---\n')?.fields).toEqual([['name', ''], ['k', 'v']])
  })
  it('해석할 수 없는 줄이 있으면 원래대로 둔다', () => {
    expect(splitFrontmatter('---\nparent:\n  child: 1\n---\n')).toBeUndefined()
    expect(splitFrontmatter('---\njust text\n---\n')).toBeUndefined()
    expect(splitFrontmatter('---\nk: [a, b\n  c]\n---\n')).toBeUndefined()
    expect(splitFrontmatter('---\n---\n')).toBeUndefined()
  })
})

describe('frontmatterHtml', () => {
  it('키 첫 글자를 대문자로 하고 값의 HTML은 이스케이프한다', () => {
    expect(frontmatterHtml([['title', '<img src=x onerror=alert(1)>']])).toBe(
      '<dl class="md-frontmatter"><dt>Title</dt><dd>&lt;img src=x onerror=alert(1)&gt;</dd></dl>\n'
    )
  })
  it('배열은 코드 칩으로 나열하고 항목도 이스케이프한다', () => {
    expect(frontmatterHtml([['skills', ['graphify', '<b>']]])).toBe(
      '<dl class="md-frontmatter"><dt>Skills</dt><dd><code>graphify</code><code>&lt;b&gt;</code></dd></dl>\n'
    )
  })
})
