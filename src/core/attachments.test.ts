import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { buildContent } from './attachments'

describe('buildContent', () => {
  it('이미지는 이미지 블록, 파일은 경로와 폴더', () => {
    const r = buildContent('봐줘', [
      { name: 'a.png', mime: 'image/png', data: 'QUJD' },
      { name: 'b.txt', path: 'C:\\docs\\b.txt' }
    ])
    expect(r.content).toEqual([
      { type: 'text', text: '봐줘\n\n첨부 파일(Read 도구로 읽을 수 있음):\n- C:\\docs\\b.txt' },
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'QUJD' } }
    ])
    expect(r.dirs).toHaveLength(1)
  })
  it('본문이 비면 기본 문구', () => {
    expect(buildContent('  ', [{ name: 'a.png', mime: 'image/png', data: 'x' }]).content[0]).toEqual({ type: 'text', text: '첨부한 파일을 확인해 주세요.' })
  })
  it('지원하지 않는 이미지 형식은 경로가 있을 때만 파일로', () => {
    const r = buildContent('x', [{ name: 'a.bmp', mime: 'image/bmp', data: 'x' }, { name: 'c.bmp', mime: 'image/bmp', data: 'x', path: '/p/c.bmp' }])
    expect(r.content).toHaveLength(1)
    expect(r.dirs).toEqual([path.dirname('/p/c.bmp')])
  })
})
