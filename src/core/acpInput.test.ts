import { describe, expect, it } from 'vitest'
import { buildAcpPrompt } from './acpInput'

describe('buildAcpPrompt', () => {
  it('첨부가 없으면 본문 텍스트 블록 하나', () => {
    expect(buildAcpPrompt(' 안녕 ', [])).toEqual([{ type: 'text', text: '안녕' }])
  })
  it('본문이 비면 첨부 확인 문구를 쓴다', () => {
    expect(buildAcpPrompt('', [{ name: 'a.txt', path: '/tmp/a.txt' }])[0]).toEqual({ type: 'text', text: '첨부한 파일을 확인해 주세요.' })
  })
  it('붙여 넣은 이미지는 base64 블록, 디스크 파일은 file:// 링크로 보낸다', () => {
    const blocks = buildAcpPrompt('보세요', [
      { name: 'p.png', mime: 'image/png', data: 'AAAA' },
      { name: 'doc.md', mime: 'text/markdown', path: '/tmp/doc.md' },
      { name: 'img.png', mime: 'image/png', path: '/tmp/img.png' }
    ])
    expect(blocks[1]).toEqual({ type: 'image', data: 'AAAA', mimeType: 'image/png' })
    expect(blocks[2]).toMatchObject({ type: 'resource_link', name: 'doc.md', mimeType: 'text/markdown' })
    expect((blocks[2] as { uri: string }).uri.startsWith('file:///')).toBe(true)
    expect(blocks[3]).toMatchObject({ type: 'resource_link', name: 'img.png' })
  })
  it('경로도 데이터도 없는 첨부는 건너뛴다', () => {
    expect(buildAcpPrompt('x', [{ name: 'n' }])).toHaveLength(1)
  })
})
