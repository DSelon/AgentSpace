import { describe, expect, it } from 'vitest'
import { hideIncompleteImage, splitTables } from './chatTable'

const TABLE = '| a | b |\n|---|:-:|\n| 1 | 2 |'

describe('splitTables', () => {
  it('표만 있으면 table 하나', () => {
    expect(splitTables(TABLE)).toEqual([{ type: 'table', text: TABLE }])
  })
  it('표 앞뒤 본문은 text로 남는다', () => {
    expect(splitTables(`앞 글\n${TABLE}\n\n뒤 글`)).toEqual([
      { type: 'text', text: '앞 글' },
      { type: 'table', text: TABLE },
      { type: 'text', text: '\n뒤 글' },
    ])
  })
  it('코드 펜스 안의 표는 text', () => {
    const src = '```\n' + TABLE + '\n```'
    expect(splitTables(src)).toEqual([{ type: 'text', text: src }])
  })
  it('머리글만 있고 구분선이 없으면 text', () => {
    expect(splitTables('| a | b |\n| 1 | 2 |')).toEqual([{ type: 'text', text: '| a | b |\n| 1 | 2 |' }])
    expect(splitTables('| a | b |')).toEqual([{ type: 'text', text: '| a | b |' }])
  })
  it('구분선까지만 온 스트리밍 중 표는 머리글만 있는 table', () => {
    expect(splitTables('| a | b |\n|---|---|')).toEqual([{ type: 'table', text: '| a | b |\n|---|---|' }])
  })
  it('정렬 표기(:--, --:)를 구분선으로 인식', () => {
    expect(splitTables('a|b\n:--|--:\n1|2')[0].type).toBe('table')
  })
  it('닫힌 mermaid 펜스는 mermaid 세그먼트(코드만)', () => {
    expect(splitTables('앞\n```mermaid\ngraph TD\n  A-->B\n```\n뒤')).toEqual([
      { type: 'text', text: '앞' },
      { type: 'mermaid', text: 'graph TD\n  A-->B' },
      { type: 'text', text: '뒤' },
    ])
  })
  it('닫히지 않은 mermaid 펜스(스트리밍)는 text, 뒤의 표도 표로 보지 않는다', () => {
    const src = '```mermaid\ngraph TD\n  A-->B'
    expect(splitTables(src)).toEqual([{ type: 'text', text: src }])
  })
  it('다른 펜스 안의 mermaid 펜스 표기는 text', () => {
    const src = '````\n```mermaid\ngraph TD\n```\n````'
    expect(splitTables(src).some((s) => s.type === 'mermaid')).toBe(false)
  })
  it('표 없는 글은 그대로', () => {
    expect(splitTables('안녕\n- 목록')).toEqual([{ type: 'text', text: '안녕\n- 목록' }])
  })
})

describe('마크다운 이미지', () => {
  it('![alt](경로)를 image 구간으로 나눈다(앞뒤 글과 줄바꿈 하나는 정리)', () => {
    expect(splitTables('앞\n![여자](C:\Files\a b.svg)\n뒤')).toEqual([
      { type: 'text', text: '앞' },
      { type: 'image', text: 'C:\Files\a b.svg', alt: '여자' },
      { type: 'text', text: '뒤' },
    ])
  })
  it('한 줄에 둘, 꺾쇠 경로와 제목, 상대 경로, file://', () => {
    const segs = splitTables('![a](<x y.png>) 와 ![b](./i/p.png "제목") ![](file:///C:/z.png)').filter((s) => s.type === 'image')
    expect(segs).toEqual([
      { type: 'image', text: 'x y.png', alt: 'a' },
      { type: 'image', text: './i/p.png', alt: 'b' },
      { type: 'image', text: 'file:///C:/z.png', alt: '' },
    ])
  })
  it('코드 펜스 안과 미완성 구문은 이미지로 보지 않는다', () => {
    const fenced = '```\n![a](b.png)\n```'
    expect(splitTables(fenced).some((s) => s.type === 'image')).toBe(false)
    expect(splitTables('![a](C:\fo').some((s) => s.type === 'image')).toBe(false)
  })
  it('[텍스트](경로) 링크는 이미지가 아니다', () => {
    expect(splitTables('[a](b.png)')).toEqual([{ type: 'text', text: '[a](b.png)' }])
  })
  it('표 안의 글과 섞여도 표는 유지', () => {
    const segs = splitTables('![a](b.png)\n\n' + TABLE)
    expect(segs.map((s) => s.type)).toEqual(['image', 'table'])
  })
  it('스트리밍 중 끝의 미완성 구문만 숨긴다', () => {
    expect(hideIncompleteImage('글 ![al')).toBe('글 ')
    expect(hideIncompleteImage('글 ![a](C:\fo')).toBe('글 ')
    expect(hideIncompleteImage('글 ![a](b.png)')).toBe('글 ![a](b.png)')
    expect(hideIncompleteImage('느낌표! 끝')).toBe('느낌표! 끝')
  })
})
