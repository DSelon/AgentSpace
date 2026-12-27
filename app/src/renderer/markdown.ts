import DOMPurify from 'dompurify'
import hljs from 'highlight.js/lib/core'
import bash from 'highlight.js/lib/languages/bash'
import cpp from 'highlight.js/lib/languages/cpp'
import csharp from 'highlight.js/lib/languages/csharp'
import css from 'highlight.js/lib/languages/css'
import diff from 'highlight.js/lib/languages/diff'
import go from 'highlight.js/lib/languages/go'
import ini from 'highlight.js/lib/languages/ini'
import java from 'highlight.js/lib/languages/java'
import javascript from 'highlight.js/lib/languages/javascript'
import json from 'highlight.js/lib/languages/json'
import kotlin from 'highlight.js/lib/languages/kotlin'
import markdown from 'highlight.js/lib/languages/markdown'
import powershell from 'highlight.js/lib/languages/powershell'
import python from 'highlight.js/lib/languages/python'
import rust from 'highlight.js/lib/languages/rust'
import sql from 'highlight.js/lib/languages/sql'
import typescript from 'highlight.js/lib/languages/typescript'
import xml from 'highlight.js/lib/languages/xml'
import yaml from 'highlight.js/lib/languages/yaml'
import { Marked, Renderer } from 'marked'
import { frontmatterHtml, splitFrontmatter } from './frontmatter'
import { escapeHtml } from './html'
import { isKeyColumn } from './table'

export { escapeHtml }

const LANGUAGES = { bash, cpp, csharp, css, diff, go, ini, java, javascript, json, kotlin, markdown, powershell, python, rust, sql, typescript, xml, yaml }
for (const [name, def] of Object.entries(LANGUAGES)) hljs.registerLanguage(name, def)

/** 표 셀을 그리는 중인지(셀 안 <br>만 줄바꿈으로 인정) */
let inTableCell = false
const BR_TAG = /^<br\s*\/?>$/i

const marked = new Marked({
  gfm: true,
  renderer: {
    code({ text, lang }) {
      const language = (lang ?? '').trim().split(/\s+/)[0].toLowerCase()
      // mermaid 블록은 자리표시자로 두고, 컴포넌트가 mermaid(strict)로 그린다.
      if (language === 'mermaid') return `<pre class="mermaid-src"><code>${escapeHtml(text)}</code></pre>\n`
      const known = language !== '' && hljs.getLanguage(language) !== undefined
      const body = known ? hljs.highlight(text, { language, ignoreIllegals: true }).value : escapeHtml(text)
      return `<pre><code class="hljs${known ? ` language-${escapeHtml(language)}` : ''}">${body}</code></pre>\n`
    },
    // 넓은 표는 문서 전체가 아니라 표 안에서만 가로 스크롤되도록 감싼다. 첫 열이 모두 짧은 표만 첫 열을 한 줄로 둔다.
    table(token) {
      const key = isKeyColumn([token.header, ...token.rows].map((row) => row[0]?.text ?? ''))
      return `<div class="md-table${key ? ' md-table-key' : ''}">${Renderer.prototype.table.call(this, token)}</div>\n`
    },
    tablecell(token) {
      inTableCell = true
      try {
        return Renderer.prototype.tablecell.call(this, token)
      } finally {
        inTableCell = false
      }
    },
    // 원본 HTML은 실행하지 않고 글자 그대로 보여준다. 표 셀 안 <br>만 줄바꿈으로 바꾼다.
    html({ text }) {
      if (inTableCell && BR_TAG.test(text)) return '<br>'
      return escapeHtml(text)
    }
  }
})

const purify = DOMPurify(window)
purify.addHook('afterSanitizeAttributes', (node) => {
  const tag = node.nodeName
  if (tag === 'IMG') {
    // 브라우저가 바로 불러오지 않도록 src를 옮겨 두고, 컴포넌트가 프로젝트 내 파일만 다시 연결한다.
    const src = node.getAttribute('src')
    if (src !== null) {
      node.removeAttribute('src')
      node.setAttribute('data-src', src)
    }
  } else if (tag === 'INPUT') {
    node.setAttribute('type', 'checkbox')
    node.setAttribute('disabled', '')
  } else if (tag === 'A') {
    node.setAttribute('rel', 'noopener noreferrer')
  }
})

/** 마크다운을 안전한 HTML 문자열로 변환(원본 HTML은 이스케이프 + 최종 sanitize). 맨 앞 frontmatter는 라벨/값 표로 표시 */
export function renderMarkdown(source: string): string {
  const fm = splitFrontmatter(source)
  const body = marked.parse(fm ? fm.body : source, { async: false })
  const html = (fm ? frontmatterHtml(fm.fields) : '') + body
  return purify.sanitize(html, { FORBID_TAGS: ['style', 'form', 'iframe', 'object', 'embed'], FORBID_ATTR: ['style'] })
}

const svgPurify = DOMPurify(window)

/** mermaid가 만든 SVG를 한 번 더 sanitize(스크립트/이벤트 속성 제거) */
export function sanitizeSvg(svg: string): string {
  return svgPurify.sanitize(svg, { USE_PROFILES: { svg: true, svgFilters: true, html: true }, ADD_TAGS: ['foreignObject'] })
}

/** 링크를 기본 브라우저로 열 수 있는지 */
export function isExternalLink(href: string): boolean {
  return /^(https?|mailto):/i.test(href)
}

export function isMarkdownFile(rel: string): boolean {
  return /\.(md|markdown)$/i.test(rel)
}

const EXT_LANGUAGE: Record<string, string> = {
  ts: 'typescript', tsx: 'typescript', mts: 'typescript', cts: 'typescript',
  js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript',
  json: 'json', jsonc: 'json', css: 'css', html: 'xml', htm: 'xml', xml: 'xml', svg: 'xml',
  py: 'python', sh: 'bash', bash: 'bash', ps1: 'powershell', java: 'java', kt: 'kotlin', go: 'go', rs: 'rust',
  c: 'cpp', h: 'cpp', cpp: 'cpp', cc: 'cpp', hpp: 'cpp', cs: 'csharp', sql: 'sql',
  yml: 'yaml', yaml: 'yaml', ini: 'ini', toml: 'ini', conf: 'ini', md: 'markdown', markdown: 'markdown', diff: 'diff', patch: 'diff'
}

/** 파일 확장자로 구문 강조한 HTML. 지원하지 않는 형식이면 이스케이프만 한 본문 */
export function highlightFile(rel: string, text: string): string {
  const language = EXT_LANGUAGE[(rel.split(/[\/]/).pop() ?? '').split('.').slice(1).pop()?.toLowerCase() ?? '']
  if (!language || text.length > 400_000) return escapeHtml(text)
  return hljs.highlight(text, { language, ignoreIllegals: true }).value
}
