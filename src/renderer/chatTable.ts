export interface ChatSegment {
  type: 'text' | 'table' | 'mermaid' | 'image'
  /** image이면 경로 */
  text: string
  /** image의 설명(alt) */
  alt?: string
}

const SEPARATOR = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/

const isSeparator = (line: string): boolean => line.includes('-') && line.includes('|') && SEPARATOR.test(line)
const isFence = (line: string): boolean => /^\s*(```|~~~)/.test(line)

const IMAGE = /!\[([^\]\n]*)\]\(\s*(<[^>\n]+>|[^)\n]+?)(?:\s+"[^"\n]*")?\s*\)/g

/** 글 구간에서 완성된 ![alt](경로)를 image 구간으로 나눈다. 코드 펜스 안은 건드리지 않는다. 이미지 앞뒤의 줄바꿈 하나는 이미지 블록이 대신한다 */
export function splitImages(text: string): ChatSegment[] {
  const parts: ChatSegment[] = []
  let pending = ''
  let fence = false
  text.split('\n').forEach((line, n) => {
    const nl = n > 0 ? '\n' : ''
    const fenceLine = isFence(line)
    if (fenceLine) fence = !fence
    if (fence || fenceLine || !line.includes('![')) {
      pending += nl + line
      return
    }
    let last = 0
    pending += nl
    for (const m of line.matchAll(IMAGE)) {
      pending += line.slice(last, m.index)
      if (pending) parts.push({ type: 'text', text: pending })
      pending = ''
      parts.push({ type: 'image', text: m[2].replace(/^<|>$/g, '').trim(), alt: m[1] })
      last = m.index + m[0].length
    }
    pending += line.slice(last)
  })
  if (pending) parts.push({ type: 'text', text: pending })
  return parts
    .map((s, i) => {
      if (s.type !== 'text') return s
      let t = s.text
      if (parts[i - 1]?.type === 'image') t = t.replace(/^\n/, '')
      if (parts[i + 1]?.type === 'image') t = t.replace(/\n$/, '')
      return { ...s, text: t }
    })
    .filter((s) => s.type !== 'text' || s.text !== '')
}

/** 스트리밍 중 끝에 걸친 미완성 이미지 구문(![al, ![a](C:\fo)은 완성될 때까지 숨긴다 */
export function hideIncompleteImage(text: string): string {
  return text.replace(/!\[[^\]\n]*(\]\([^)\n]*)?$/, '')
}

/** 말풍선 본문을 표(머리글+구분선+행), 닫힌 mermaid 코드 블록, 나머지 글로 나눈다. 코드 펜스 안은 표로 보지 않는다 */
export function splitTables(text: string): ChatSegment[] {
  const lines = text.split('\n')
  const out: ChatSegment[] = []
  let buf: string[] = []
  let fence = false
  const flush = (): void => {
    if (buf.length > 0) out.push(...splitImages(buf.join('\n')))
    buf = []
  }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (!fence && /^\s*```mermaid\s*$/.test(line)) {
      const close = lines.findIndex((l, j) => j > i && /^\s*```\s*$/.test(l))
      if (close > 0) {
        flush()
        out.push({ type: 'mermaid', text: lines.slice(i + 1, close).join('\n') })
        i = close
        continue
      }
    }
    if (isFence(line)) fence = !fence
    else if (!fence && line.includes('|') && i + 1 < lines.length && isSeparator(lines[i + 1])) {
      let end = i + 2
      while (end < lines.length && lines[end].trim() !== '' && lines[end].includes('|')) end++
      flush()
      out.push({ type: 'table', text: lines.slice(i, end).join('\n') })
      i = end - 1
      continue
    }
    buf.push(line)
  }
  flush()
  return out
}
