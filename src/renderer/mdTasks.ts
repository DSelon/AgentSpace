import { splitFrontmatter } from './frontmatter'

/** 체크박스 목록 줄: `- [ ] x`, `1. [x] x`, 인용·들여쓰기 안쪽 포함. 대괄호 안 글자의 위치(col)를 잡는다 */
const TASK_LINE = /^((?: {0,3}>)*[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+\[)([ xX])\][ \t]/
const FENCE = /^(?: {0,3}>)*[ \t]*(`{3,}|~{3,})(.*)$/

interface TaskPos {
  line: number
  col: number
}

/** 본문(frontmatter 제외)에서 코드 블록 밖 체크박스를 문서 순서대로 찾는다. 화면의 체크박스 순서와 같다 */
function findTasks(lines: string[]): TaskPos[] {
  const out: TaskPos[] = []
  const joined = lines.join('\n')
  const fm = splitFrontmatter(joined)
  let from = fm ? lines.length - fm.body.split('\n').length : 0
  if (from < 0) from = 0
  let fence: { ch: string; len: number } | undefined
  for (let i = from; i < lines.length; i++) {
    const line = lines[i]
    const f = FENCE.exec(line)
    if (fence) {
      if (f && f[1][0] === fence.ch && f[1].length >= fence.len && f[2].trim() === '') fence = undefined
      continue
    }
    if (f && !(f[1][0] === '`' && f[2].includes('`'))) {
      fence = { ch: f[1][0], len: f[1].length }
      continue
    }
    const m = TASK_LINE.exec(line)
    if (m) out.push({ line: i, col: m[1].length })
  }
  return out
}

/** 마크다운 원문 속 체크박스 개수(frontmatter·코드 블록 제외) */
export function countTasks(text: string): number {
  return findTasks(text.split(/\r?\n/)).length
}

/** n번째(0부터) 체크박스의 [ ] <-> [x]만 바꾼 원문. 없으면 undefined. 줄바꿈은 그대로 둔다 */
export function toggleTask(text: string, n: number): string | undefined {
  const lines = text.split('\n')
  const t = findTasks(lines.map((l) => l.replace(/\r$/, '')))[n]
  if (!t) return undefined
  const line = lines[t.line]
  lines[t.line] = line.slice(0, t.col) + (line[t.col] === ' ' ? 'x' : ' ') + line.slice(t.col + 1)
  return lines.join('\n')
}
