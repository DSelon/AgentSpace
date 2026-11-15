import { escapeHtml } from './markdown'
import type { FoldRange } from './fold'

export type { FoldRange }
export interface CodeLines {
  /** 줄별 HTML(구문 강조 span은 줄마다 닫고 다시 연다) */
  lines: string[]
  folds: Map<number, FoldRange>
}

const OPEN = '{[('
const CLOSE = '}])'
const LITERAL = /\bhljs-(string|comment|regexp|meta-string|quote)\b/

/**
 * hljs가 만든 HTML을 줄 단위로 나누고, 괄호 짝({} [] ())으로 접을 수 있는 구간을 찾는다.
 * 문자열·주석·정규식 안의 괄호는 세지 않는다.
 */
export function splitCodeLines(html: string): CodeLines {
  const root = document.createElement('template')
  root.innerHTML = html
  const lines: string[] = []
  const stack: string[] = []
  let cur = ''
  let literal = 0
  const marks: { line: number; open: boolean; ch: string }[] = []

  const walk = (node: Node): void => {
    if (node.nodeType === Node.TEXT_NODE) {
      const parts = (node.textContent ?? '').split('\n')
      parts.forEach((part, i) => {
        if (i > 0) {
          lines.push(cur + '</span>'.repeat(stack.length))
          cur = stack.join('')
        }
        cur += escapeHtml(part)
        if (!literal) {
          for (const ch of part) {
            if (OPEN.includes(ch)) marks.push({ line: lines.length, open: true, ch })
            else if (CLOSE.includes(ch)) marks.push({ line: lines.length, open: false, ch })
          }
        }
      })
    } else if (node instanceof HTMLElement) {
      const cls = node.className
      const tag = `<span class="${escapeHtml(cls)}">`
      const isLiteral = LITERAL.test(cls)
      stack.push(tag)
      cur += tag
      if (isLiteral) literal++
      node.childNodes.forEach(walk)
      if (isLiteral) literal--
      stack.pop()
      cur += '</span>'
    }
  }
  root.content.childNodes.forEach(walk)
  lines.push(cur)
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop() // 끝의 개행

  const folds = new Map<number, FoldRange>()
  const open: { line: number; ch: string }[] = []
  for (const m of marks) {
    if (m.open) open.push({ line: m.line, ch: m.ch })
    else {
      const o = open.pop()
      if (!o || OPEN.indexOf(o.ch) !== CLOSE.indexOf(m.ch)) continue
      if (m.line - o.line >= 2 && !folds.has(o.line)) folds.set(o.line, { start: o.line, end: m.line })
    }
  }
  return { lines, folds }
}
