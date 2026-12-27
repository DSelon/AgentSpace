import { escapeHtml } from './html'

export type FrontmatterValue = string | string[]

export interface Frontmatter {
  fields: [string, FrontmatterValue][]
  body: string
}

const FIELD = /^([A-Za-z_][\w-]*)[ \t]*:[ \t]*(.*?)[ \t]*$/
const ITEM = /^[ \t]*-[ \t]+(.*?)[ \t]*$/
const BLOCK_SCALAR = /^([|>])[+-]?\d*$/

/**
 * 파일 맨 앞 `---` ... `---` 블록을 `key: value` 목록과 본문으로 나눈다.
 * 값은 문자열이거나(여러 줄 포함) 배열(`- x` 목록, `[a, b]`)이다.
 * 중첩 맵 등 해석할 수 없는 줄이 있으면 undefined(원래대로 렌더링).
 */
export function splitFrontmatter(source: string): Frontmatter | undefined {
  const lines = source.replace(/^﻿/, '').split(/\r?\n/)
  if (lines[0].trimEnd() !== '---') return undefined
  const end = lines.findIndex((l, i) => i > 0 && l.trimEnd() === '---')
  if (end < 0) return undefined
  const block = lines.slice(1, end)
  const fields: [string, FrontmatterValue][] = []
  for (let i = 0; i < block.length; i++) {
    if (block[i].trim() === '') continue
    const m = FIELD.exec(block[i])
    if (!m) return undefined
    // 이 키에 딸린 줄: 들여쓴 줄, 빈 줄, 맨 앞 `- x`
    const rest: string[] = []
    while (i + 1 < block.length && (/^\s/.test(block[i + 1]) || block[i + 1] === '' || ITEM.test(block[i + 1]))) rest.push(block[++i])
    while (rest.length > 0 && rest[rest.length - 1].trim() === '') rest.pop()
    const value = parseValue(m[2], rest)
    if (value === undefined) return undefined
    fields.push([m[1], value])
  }
  if (fields.length === 0) return undefined
  return { fields, body: lines.slice(end + 1).join('\n') }
}

function parseValue(inline: string, rest: string[]): FrontmatterValue | undefined {
  const scalar = BLOCK_SCALAR.exec(inline)
  if (scalar) {
    const text = rest.map((l) => l.trim())
    return scalar[1] === '|' ? text.join('\n') : text.map((l) => (l === '' ? '\n' : l)).join(' ').replace(/ ?\n ?/g, '\n')
  }
  if (inline === '') {
    if (rest.length === 0) return ''
    const items = rest.filter((l) => l.trim() !== '')
    if (items.every((l) => ITEM.test(l))) return items.map((l) => unquote(ITEM.exec(l)![1]))
    return continuation('', rest)
  }
  if (inline[0] === '[') {
    if (rest.length > 0 || inline[inline.length - 1] !== ']') return undefined
    return inline.slice(1, -1).split(',').map((s) => unquote(s.trim())).filter((s) => s !== '')
  }
  return rest.length > 0 ? continuation(inline, rest) : unquote(inline)
}

/** 이어지는 줄을 공백 하나로 이어 붙인다. 이어지는 줄이 `key: value`(중첩 맵)면 해석하지 않는다. */
function continuation(first: string, rest: string[]): string | undefined {
  const more = rest.map((l) => l.trim()).filter((l) => l !== '')
  if (more.some((l) => FIELD.test(l))) return undefined
  return unquote([first, ...more].filter((l) => l !== '').join(' '))
}

function unquote(v: string): string {
  if (v.length >= 2 && (v[0] === '"' || v[0] === "'") && v[v.length - 1] === v[0]) return v.slice(1, -1)
  return v
}

/** 라벨(키 첫 글자 대문자)/값 2열 HTML. 값은 마크다운으로 해석하지 않고 글자 그대로 두며, 배열은 코드 칩으로 나열한다. */
export function frontmatterHtml(fields: [string, FrontmatterValue][]): string {
  const rows = fields.map(([k, v]) => {
    const value = Array.isArray(v) ? v.map((s) => `<code>${escapeHtml(s)}</code>`).join('') : escapeHtml(v)
    return `<dt>${escapeHtml(k.charAt(0).toUpperCase() + k.slice(1))}</dt><dd>${value}</dd>`
  })
  return `<dl class="md-frontmatter">${rows.join('')}</dl>\n`
}
