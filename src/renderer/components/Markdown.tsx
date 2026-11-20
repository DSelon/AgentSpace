import { useEffect, useMemo, useRef, useState, type MouseEvent } from 'react'
import { escapeHtml, isExternalLink, renderMarkdown, sanitizeSvg } from '../markdown'
import { mermaidLoadError } from '../mermaidError'

interface Props {
  source: string
  /** 이미지 상대 경로의 기준이 되는 마크다운 파일 경로 */
  mdRel: string
  dark: boolean
  /** 본문 속 프로젝트 파일 링크를 눌렀을 때(프로젝트 상대 경로) */
  onOpenFile(rel: string): void
}

let mermaidSeq = 0

const ICON_ATTRS = 'width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"'
const ZOOM_ICON = `<svg ${ICON_ATTRS}><path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/></svg>`
const CODE_ICON = `<svg ${ICON_ATTRS}><path d="m16 18 6-6-6-6M8 6l-6 6 6 6"/></svg>`

/** 마크다운 미리보기. 렌더된 HTML은 sanitize를 거치며, 링크는 외부 브라우저로, 이미지는 프로젝트 안의 파일만 연결한다. */
export function Markdown({ source, mdRel, dark, onOpenFile }: Props) {
  const ref = useRef<HTMLDivElement>(null)
  const html = useMemo(() => renderMarkdown(source), [source])
  const [zoom, setZoom] = useState<string>()

  useEffect(() => {
    if (zoom === undefined) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setZoom(undefined)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [zoom])

  useEffect(() => {
    const root = ref.current
    if (!root) return
    let alive = true

    const blocked = (img: HTMLImageElement, src: string): void => {
      const holder = document.createElement('span')
      holder.className = 'img-blocked'
      holder.textContent = img.alt || src
      img.replaceWith(holder)
    }
    for (const img of root.querySelectorAll<HTMLImageElement>('img')) {
      const src = img.dataset.src
      if (src === undefined) {
        blocked(img, '') // sanitize가 src를 제거한 경우(예: C:/ 절대 경로)
        continue
      }
      void window.api.readImage(mdRel, src).then((url) => {
        if (!alive) return
        if (url) img.src = url
        else blocked(img, src)
      })
    }

    // 본문 속 파일 경로(코드 블록 밖 인라인 코드, 외부·#앵커가 아닌 링크) 중 프로젝트에 있는 파일만 앱 안 탭으로 여는 링크로 바꾼다.
    const codes = [...root.querySelectorAll('code')].filter((c) => !c.closest('pre, a') && /^\S+$/.test(c.textContent ?? ''))
    const links = [...root.querySelectorAll<HTMLAnchorElement>('a[href]')].filter((a) => {
      const href = a.getAttribute('href') ?? ''
      return href !== '' && !href.startsWith('#') && !isExternalLink(href)
    })
    const targets = [...new Set([...codes.map((c) => c.textContent ?? ''), ...links.map((a) => a.getAttribute('href') ?? '')])]
    if (targets.length > 0) {
      void window.api.resolveFileLinks(mdRel, targets).then((rels) => {
        if (!alive) return
        const found = new Map(targets.map((t, i) => [t, rels[i]]))
        for (const code of codes) {
          const rel = found.get(code.textContent ?? '')
          if (!rel) continue
          const a = document.createElement('a')
          a.className = 'md-file-link'
          a.href = '#'
          a.dataset.rel = rel
          a.textContent = code.textContent
          code.replaceWith(a)
        }
        for (const a of links) {
          const rel = found.get(a.getAttribute('href') ?? '')
          if (rel) a.dataset.rel = rel
        }
      })
    }

    const blocks = [...root.querySelectorAll<HTMLElement>('pre.mermaid-src')]
    if (blocks.length > 0) {
      const showError = (pre: HTMLElement, message: string): void => {
        const holder = document.createElement('div')
        holder.className = 'mermaid-block'
        holder.innerHTML = `<div><div class="mermaid-error">${escapeHtml(message)}</div><pre><code>${escapeHtml(pre.textContent ?? '')}</code></pre></div>`
        pre.replaceWith(holder)
      }
      void import('mermaid').then(async ({ default: mermaid }) => {
        // 앱 테마 토큰에서 색을 읽어 다이어그램을 같은 팔레트로 그린다.
        const css = getComputedStyle(document.documentElement)
        const tok = (name: string): string => css.getPropertyValue(name).trim()
        mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', layout: 'dagre', look: 'classic', theme: 'base', darkMode: dark, suppressErrorRendering: true,
          themeVariables: {
            background: tok('--panel'), fontFamily: css.fontFamily, fontSize: '12px',
            primaryColor: tok('--panel2'), primaryTextColor: tok('--text'), primaryBorderColor: tok('--accent'),
            secondaryColor: tok('--hover'), secondaryTextColor: tok('--text'), secondaryBorderColor: tok('--border-strong'),
            tertiaryColor: tok('--panel-sunken'), tertiaryTextColor: tok('--text'), tertiaryBorderColor: tok('--border'),
            lineColor: tok('--faint'), textColor: tok('--text'), mainBkg: tok('--panel2'), nodeBorder: tok('--accent'),
            clusterBkg: tok('--panel'), clusterBorder: tok('--border-strong'), titleColor: tok('--md-teal'), edgeLabelBackground: tok('--md-edge-label'),
            noteBkgColor: tok('--select'), noteTextColor: tok('--text'), noteBorderColor: tok('--accent'),
            actorBkg: tok('--panel2'), actorBorder: tok('--accent'), actorTextColor: tok('--text'), actorLineColor: tok('--border-strong'),
            signalColor: tok('--muted'), signalTextColor: tok('--text'), labelBoxBkgColor: tok('--panel2'), labelBoxBorderColor: tok('--border-strong'),
            labelTextColor: tok('--text'), loopTextColor: tok('--text')
          },
          // HTML 라벨(foreignObject)은 sanitize에서 지워지므로 SVG 글자로 그린다.
          htmlLabels: false,
          flowchart: { htmlLabels: false, rankSpacing: 38, nodeSpacing: 34, padding: 12, wrappingWidth: 400, minNodeWidth: 0 }
        })
        for (const pre of blocks) {
          if (!alive) return
          const code = pre.textContent ?? ''
          const holder = document.createElement('div')
          try {
            const { svg } = await mermaid.render(`mmd-${++mermaidSeq}`, code)
            holder.className = 'mermaid-card'
            holder.innerHTML =
              `<div class="mermaid-tools"><button type="button" data-act="zoom" title="크게 보기" aria-label="크게 보기">${ZOOM_ICON}</button>` +
              `<button type="button" data-act="code" title="코드 보기" aria-label="코드 보기">${CODE_ICON}</button></div>` +
              `<div class="mermaid-block">${sanitizeSvg(svg)}</div><pre class="mermaid-code"><code>${escapeHtml(code)}</code></pre>`
          } catch (e) {
            holder.className = 'mermaid-block'
            holder.innerHTML = `<div><div class="mermaid-error">${escapeHtml((e as Error).message.split('\n')[0])}</div><pre><code>${escapeHtml(code)}</code></pre></div>`
          }
          if (alive) pre.replaceWith(holder)
        }
      }).catch((e: unknown) => {
        // 모듈 로드 실패(예: 앱 실행 중 재빌드로 청크 파일이 사라짐)가 조용히 묻히지 않게 남은 블록에 오류를 표시한다.
        if (alive) for (const pre of blocks) if (pre.isConnected) showError(pre, mermaidLoadError(e))
      })
    }
    return () => {
      alive = false
    }
  }, [html, mdRel, dark])

  const onClick = (e: MouseEvent<HTMLDivElement>): void => {
    const btn = (e.target as HTMLElement).closest<HTMLElement>('button[data-act]')
    const card = btn?.closest<HTMLElement>('.mermaid-card')
    if (btn && card) {
      if (btn.dataset.act === 'code') card.classList.toggle('show-code')
      else setZoom(card.querySelector('.mermaid-block')?.innerHTML)
      return
    }
    const a = (e.target as HTMLElement).closest('a')
    if (!a) return
    e.preventDefault()
    if (a.dataset.rel) {
      onOpenFile(a.dataset.rel)
      return
    }
    const href = a.getAttribute('href') ?? ''
    if (isExternalLink(href)) void window.api.openExternal(href)
  }

  return (
    <>
      <div key={dark ? 'dark' : 'light'} ref={ref} className="md" onClick={onClick} dangerouslySetInnerHTML={{ __html: html }} />
      {zoom !== undefined && (
        <div className="backdrop" onClick={() => setZoom(undefined)}>
          <div className="mermaid-zoom" onClick={(e) => e.stopPropagation()} dangerouslySetInnerHTML={{ __html: zoom }} />
        </div>
      )}
    </>
  )
}
