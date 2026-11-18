import { escapeHtml } from './html'

export interface Frontmatter {
  fields: [string, string][]
  body: string
}

const FIELD = /^([A-Za-z_][\w-]*)[ \t]*:[ \t]*(.*?)[ \t]*$/

/**
 * 파일 맨 앞 `---` ... `---` 블록을 `key: value` 목록과 본문으로 나눈다.
 * 블록 안에 단순 `key: value`가 아닌 줄(목록, 중첩 등)이 있으면 undefined(원래대로 렌더링).
 */
export function splitFrontmatter(source: string): Frontmatter | undefined {
  const lines = source.replace(/^﻿/, '').split(/\r?\n/)
  if (lines[0].trimEnd() !== '---') return undefined
  const end = lines.findIndex((l, i) => i > 0 && l.trimEnd() === '---')
  if (end < 0) return undefined
  const fields: [string, string][] = []
  for (const line of lines.slice(1, end)) {
    if (line.trim() === '') continue
    const m = FIELD.exec(line)
    if (!m) return undefined
    fields.push([m[1], unquote(m[2])])
  }
  if (fields.length === 0) return undefined
  return { fields, body: lines.slice(end + 1).join('\n') }
}

function unquote(v: string): string {
  if (v.length >= 2 && (v[0] === '"' || v[0] === "'") && v[v.length - 1] === v[0]) return v.slice(1, -1)
  return v
}

/** 라벨(키 첫 글자 대문자)/값 2열 HTML. 값은 마크다운으로 해석하지 않고 글자 그대로 둔다. */
export function frontmatterHtml(fields: [string, string][]): string {
  const rows = fields.map(([k, v]) => `<dt>${escapeHtml(k.charAt(0).toUpperCase() + k.slice(1))}</dt><dd>${escapeHtml(v)}</dd>`)
  return `<dl class="md-frontmatter">${rows.join('')}</dl>\n`
}
