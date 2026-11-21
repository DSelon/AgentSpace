import { describe, expect, it } from 'vitest'
import { splitTables } from './chatTable'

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
