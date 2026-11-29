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

export const MEDIA_SCHEME = 'agentspace-media'

/** 프로젝트 안 파일(rel)을 미디어 스킴 주소로. version은 파일이 바뀔 때 다시 읽게 하는 값 */
export function mediaUrl(rel: string, version: number): string {
  return `${MEDIA_SCHEME}://f/${rel.split('/').map(encodeURIComponent).join('/')}?v=${version}`
}

/** mediaUrl의 경로 부분을 프로젝트 상대 경로로 되돌린다 */
export function relFromMediaPath(pathname: string): string {
  return pathname.replace(/^\//, '').split('/').map(decodeURIComponent).join('/')
}
