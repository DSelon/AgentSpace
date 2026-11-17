import { useEffect, useMemo, useRef, type MouseEvent } from 'react'
import { escapeHtml, isExternalLink, renderMarkdown, sanitizeSvg } from '../markdown'

interface Props {
  source: string
  /** 이미지 상대 경로의 기준이 되는 마크다운 파일 경로 */
  mdRel: string
  dark: boolean
  look: string
}

let mermaidSeq = 0

/** 마크다운 미리보기. 렌더된 HTML은 sanitize를 거치며, 링크는 외부 브라우저로, 이미지는 프로젝트 안의 파일만 연결한다. */
export function Markdown({ source, mdRel, dark, look }: Props) {
  const ref = useRef<HTMLDivElement>(null)
  const html = useMemo(() => renderMarkdown(source), [source])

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

    const blocks = [...root.querySelectorAll<HTMLElement>('pre.mermaid-src')]
    if (blocks.length > 0) {
      void import('mermaid').then(async ({ default: mermaid }) => {
        // 앱 테마 토큰에서 색을 읽어 다이어그램을 같은 팔레트로 그린다.
        const css = getComputedStyle(document.documentElement)
        const tok = (name: string): string => css.getPropertyValue(name).trim()
        mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: 'base', darkMode: dark, suppressErrorRendering: true,
          themeVariables: {
            background: tok('--panel'), fontFamily: css.fontFamily, fontSize: '14px',
            primaryColor: tok('--panel2'), primaryTextColor: tok('--text'), primaryBorderColor: tok('--accent'),
            secondaryColor: tok('--hover'), secondaryTextColor: tok('--text'), secondaryBorderColor: tok('--border-strong'),
            tertiaryColor: tok('--panel-sunken'), tertiaryTextColor: tok('--text'), tertiaryBorderColor: tok('--border'),
            lineColor: tok('--muted'), textColor: tok('--text'), mainBkg: tok('--panel2'), nodeBorder: tok('--accent'),
            clusterBkg: tok('--panel-sunken'), clusterBorder: tok('--border-strong'), edgeLabelBackground: tok('--panel'),
            noteBkgColor: tok('--select'), noteTextColor: tok('--text'), noteBorderColor: tok('--accent'),
            actorBkg: tok('--panel2'), actorBorder: tok('--accent'), actorTextColor: tok('--text'), actorLineColor: tok('--border-strong'),
            signalColor: tok('--muted'), signalTextColor: tok('--text'), labelBoxBkgColor: tok('--panel2'), labelBoxBorderColor: tok('--border-strong'),
            labelTextColor: tok('--text'), loopTextColor: tok('--text')
          },
          // HTML 라벨(foreignObject)은 sanitize에서 지워지므로 SVG 글자로 그린다.
          htmlLabels: false,
          flowchart: { htmlLabels: false }
        })
        for (const pre of blocks) {
          if (!alive) return
          const code = pre.textContent ?? ''
          const holder = document.createElement('div')
          holder.className = 'mermaid-block'
          try {
            const { svg } = await mermaid.render(`mmd-${++mermaidSeq}`, code)
            holder.innerHTML = sanitizeSvg(svg)
          } catch (e) {
            holder.innerHTML = `<div><div class="mermaid-error">${escapeHtml((e as Error).message.split('\n')[0])}</div><pre><code>${escapeHtml(code)}</code></pre></div>`
          }
          if (alive) pre.replaceWith(holder)
        }
      })
    }
    return () => {
      alive = false
    }
  }, [html, mdRel, dark, look])

  const onClick = (e: MouseEvent<HTMLDivElement>): void => {
    const a = (e.target as HTMLElement).closest('a')
    if (!a) return
    e.preventDefault()
    const href = a.getAttribute('href') ?? ''
    if (isExternalLink(href)) void window.api.openExternal(href)
  }

  return <div key={`${look}-${dark ? 'dark' : 'light'}`} ref={ref} className="md" onClick={onClick} dangerouslySetInnerHTML={{ __html: html }} />
}
