export interface ChatSegment {
  type: 'text' | 'table' | 'mermaid'
  text: string
}

const SEPARATOR = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/

const isSeparator = (line: string): boolean => line.includes('-') && line.includes('|') && SEPARATOR.test(line)
const isFence = (line: string): boolean => /^\s*(```|~~~)/.test(line)

/** 말풍선 본문을 표(머리글+구분선+행), 닫힌 mermaid 코드 블록, 나머지 글로 나눈다. 코드 펜스 안은 표로 보지 않는다 */
export function splitTables(text: string): ChatSegment[] {
  const lines = text.split('\n')
  const out: ChatSegment[] = []
  let buf: string[] = []
  let fence = false
  const flush = (): void => {
    if (buf.length > 0) out.push({ type: 'text', text: buf.join('\n') })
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
