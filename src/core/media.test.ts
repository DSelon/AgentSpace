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
    const u = new URL(mediaUrl('http://127.0.0.1:1/tok', '폴더/내 사진 #1.png', 3))
    expect(u.searchParams.get('v')).toBe('3')
    expect(relFromMediaPath(u.pathname.slice('/tok'.length))).toBe('폴더/내 사진 #1.png')
  })
})

import { parseRange } from './media'
describe('parseRange', () => {
  it('헤더가 없으면 전체', () => expect(parseRange(null, 100)).toBeUndefined())
  it('시작-끝, 시작-, 끝 N바이트', () => {
    expect(parseRange('bytes=0-9', 100)).toEqual({ start: 0, end: 9 })
    expect(parseRange('bytes=10-', 100)).toEqual({ start: 10, end: 99 })
    expect(parseRange('bytes=-20', 100)).toEqual({ start: 80, end: 99 })
    expect(parseRange('bytes=90-500', 100)).toEqual({ start: 90, end: 99 })
  })
  it('범위를 벗어나거나 형식이 틀리면 invalid', () => {
    expect(parseRange('bytes=100-', 100)).toBe('invalid')
    expect(parseRange('bytes=5-2', 100)).toBe('invalid')
    expect(parseRange('items=0-1', 100)).toBe('invalid')
    expect(parseRange('bytes=0-1,5-6', 100)).toBe('invalid')
  })
})
