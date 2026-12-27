import { describe, expect, it } from 'vitest'
import { buildCodexInput } from './codexInput'

describe('buildCodexInput', () => {
  it('텍스트만 있으면 text 아이템 하나', () => {
    expect(buildCodexInput(' 안녕 ', [])).toEqual([{ type: 'text', text: '안녕', text_elements: [] }])
  })
  it('경로가 있는 이미지는 localImage, 경로 없는 붙여넣기 이미지는 data URL', () => {
    const input = buildCodexInput('보세요', [
      { name: 'a.png', mime: 'image/png', path: 'C:\\p\\a.png', data: 'AAAA' },
      { name: 'b.png', mime: 'image/png', data: 'BBBB' }
    ])
    expect(input).toEqual([
      { type: 'text', text: '보세요', text_elements: [] },
      { type: 'localImage', path: 'C:\\p\\a.png' },
      { type: 'image', url: 'data:image/png;base64,BBBB' }
    ])
  })
  it('이미지가 아닌 파일은 경로를 본문에 적는다', () => {
    const [text] = buildCodexInput('읽어', [{ name: 'n.txt', mime: 'text/plain', path: 'C:\\p\\n.txt' }])
    expect(text).toMatchObject({ type: 'text' })
    expect((text as { text: string }).text).toContain('n.txt')
  })
  it('본문이 비어도 첨부만으로 보낼 수 있다', () => {
    const [text] = buildCodexInput('', [{ name: 'a.png', mime: 'image/png', path: 'x.png' }])
    expect((text as { text: string }).text.length).toBeGreaterThan(0)
  })
})
