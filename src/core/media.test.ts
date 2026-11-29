import { describe, expect, it } from 'vitest'
import { mediaKind, mediaUrl, relFromMediaPath } from './media'

describe('mediaKind', () => {
  it('확장자로 사진·동영상·오디오를 구분한다(대소문자 무시)', () => {
    expect(mediaKind('a/b.PNG')).toBe('image')
    expect(mediaKind('x.svg')).toBe('image')
    expect(mediaKind('clip.mp4')).toBe('video')
    expect(mediaKind('s/song.Mp3')).toBe('audio')
  })
  it('미디어가 아니거나 확장자가 없으면 undefined', () => {
    expect(mediaKind('a.ts')).toBeUndefined()
    expect(mediaKind('README')).toBeUndefined()
    expect(mediaKind('dir.png/file')).toBeUndefined()
  })
})

describe('mediaUrl', () => {
  it('한글·공백 경로가 왕복된다', () => {
    const u = new URL(mediaUrl('폴더/내 사진 #1.png', 3))
    expect(u.searchParams.get('v')).toBe('3')
    expect(relFromMediaPath(u.pathname)).toBe('폴더/내 사진 #1.png')
  })
})
