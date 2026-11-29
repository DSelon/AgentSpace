export type MediaKind = 'image' | 'video' | 'audio'

const KINDS: Record<string, MediaKind> = {
  png: 'image', jpg: 'image', jpeg: 'image', gif: 'image', webp: 'image', svg: 'image', bmp: 'image', ico: 'image', avif: 'image',
  mp4: 'video', webm: 'video', mov: 'video', m4v: 'video', ogv: 'video',
  mp3: 'audio', wav: 'audio', ogg: 'audio', oga: 'audio', m4a: 'audio', flac: 'audio', aac: 'audio', opus: 'audio'
}

/** 확장자로 본 미디어 종류. 미디어가 아니면 undefined */
export function mediaKind(rel: string): MediaKind | undefined {
  const name = rel.slice(rel.lastIndexOf('/') + 1)
  const dot = name.lastIndexOf('.')
  return dot < 0 ? undefined : KINDS[name.slice(dot + 1).toLowerCase()]
}

/** 프로젝트 안 파일(rel)의 미디어 서버 주소. base는 서버 주소의 앞부분, version은 파일이 바뀔 때 다시 읽게 하는 값 */
export function mediaUrl(base: string, rel: string, version: number): string {
  return `${base}/${rel.split('/').map(encodeURIComponent).join('/')}?v=${version}`
}

/** mediaUrl의 경로 부분('/'로 시작, 토큰 제외)을 프로젝트 상대 경로로 되돌린다 */
export function relFromMediaPath(pathname: string): string {
  return pathname.replace(/^\//, '').split('/').map(decodeURIComponent).join('/')
}

const MIME: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', bmp: 'image/bmp', ico: 'image/x-icon', avif: 'image/avif',
  mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', ogv: 'video/ogg',
  mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', oga: 'audio/ogg', m4a: 'audio/mp4', flac: 'audio/flac', aac: 'audio/aac', opus: 'audio/ogg'
}

/** 확장자로 본 MIME 형식. 모르면 application/octet-stream */
export function mediaMime(rel: string): string {
  return MIME[rel.slice(rel.lastIndexOf('.') + 1).toLowerCase()] ?? 'application/octet-stream'
}

/**
 * Range 요청 헤더를 바이트 구간으로. 헤더가 없으면 undefined(전체), 형식이 틀렸거나 범위를 벗어나면 'invalid'(416).
 * 동영상은 206 + Content-Range가 있어야 재생·탐색이 되므로 직접 응답한다.
 */
export function parseRange(header: string | null, size: number): { start: number; end: number } | 'invalid' | undefined {
  if (!header) return undefined
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim())
  if (!m || (m[1] === '' && m[2] === '')) return 'invalid'
  let start: number
  let end: number
  if (m[1] === '') {
    const n = Number(m[2])
    if (n === 0) return 'invalid'
    start = Math.max(0, size - n)
    end = size - 1
  } else {
    start = Number(m[1])
    end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1)
  }
  return start >= size || start > end ? 'invalid' : { start, end }
}
