import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react'
import { centered, fitScale, wheelFactor, zoomAt, type View } from '../../core/imageZoom'
import { Icon } from './Icons'
import { escapeHtml, sanitizeSvg } from '../markdown'
import { mermaidLoadError } from '../mermaidError'

let mermaidSeq = 0

const ICON_ATTRS = 'width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"'
const ZOOM_ICON = `<svg ${ICON_ATTRS}><path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/></svg>`
const CODE_ICON = `<svg ${ICON_ATTRS}><path d="m16 18 6-6-6-6M8 6l-6 6 6 6"/></svg>`

/** 자리표시자(pre.mermaid-src)를 mermaid(strict)로 그린 카드(확대·코드 보기 버튼 포함)로 바꾼다. 실패하면 오류 한 줄과 원본 코드를 보여준다. */
export function renderMermaidBlocks(blocks: HTMLElement[], dark: boolean, alive: () => boolean): void {
  if (blocks.length === 0) return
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
      if (!alive()) return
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
      if (alive()) pre.replaceWith(holder)
    }
  }).catch((e: unknown) => {
    // 모듈 로드 실패(예: 앱 실행 중 재빌드로 청크 파일이 사라짐)가 조용히 묻히지 않게 남은 블록에 오류를 표시한다.
    if (alive()) for (const pre of blocks) if (pre.isConnected) showError(pre, mermaidLoadError(e))
  })
}

const ZOOM_MARGIN = 48
const ZOOM_FIT_MAX = 2
type Size = { w: number; h: number }

/** 확대 창: 처음엔 도식 전체가 보이게 맞추고, 휠 Up은 확대·Down은 축소(커서 기준), 드래그로 이동, 더블클릭으로 맞춤 복귀 */
function MermaidZoom({ html, onClose }: { html: string; onClose(): void }) {
  const box = useRef<HTMLDivElement>(null)
  const body = useRef<HTMLDivElement>(null)
  const [nat, setNat] = useState<Size>()
  const [view, setView] = useState<View>()
  const fitMode = useRef(true)
  const drag = useRef<{ id: number; x: number; y: number; vx: number; vy: number } | undefined>(undefined)
  const [dragging, setDragging] = useState(false)

  const fit = useCallback((n: Size) => {
    const el = box.current
    if (!el) return
    const b = { w: el.clientWidth, h: el.clientHeight }
    const avail = { w: b.w - ZOOM_MARGIN * 2, h: b.h - ZOOM_MARGIN * 2 }
    fitMode.current = true
    setView(centered(b, n, fitScale(avail, n, ZOOM_FIT_MAX)))
  }, [])

  useLayoutEffect(() => {
    const svg = body.current?.querySelector('svg')
    const vb = svg?.viewBox.baseVal
    const n = vb && vb.width > 0 && vb.height > 0 ? { w: vb.width, h: vb.height } : { w: svg?.clientWidth || 1, h: svg?.clientHeight || 1 }
    setNat(n)
    fit(n)
  }, [html, fit])

  useEffect(() => {
    const el = box.current
    if (!el || !nat) return
    const ro = new ResizeObserver(() => fitMode.current && fit(nat))
    ro.observe(el)
    return () => ro.disconnect()
  }, [nat, fit])

  useEffect(() => {
    const el = box.current
    if (!el) return
    const onWheel = (e: WheelEvent): void => {
      e.preventDefault()
      const r = el.getBoundingClientRect()
      fitMode.current = false
      setView((v) => v && zoomAt(v, wheelFactor(e.deltaY), e.clientX - r.left, e.clientY - r.top))
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [])

  const onBar = (e: { target: EventTarget }): boolean => (e.target as HTMLElement).closest('.lightbox-close') !== null
  return (
    <div
      ref={box}
      className={dragging ? 'mermaid-zoom dragging' : 'mermaid-zoom'}
      onClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => {
        if (e.button !== 0 || !view || onBar(e)) return
        e.currentTarget.setPointerCapture(e.pointerId)
        drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, vx: view.x, vy: view.y }
        setDragging(true)
      }}
      onPointerMove={(e) => {
        const d = drag.current
        if (!d || d.id !== e.pointerId) return
        fitMode.current = false
        setView((v) => v && { ...v, x: d.vx + e.clientX - d.x, y: d.vy + e.clientY - d.y })
      }}
      onPointerUp={(e) => {
        if (drag.current?.id === e.pointerId) {
          drag.current = undefined
          setDragging(false)
        }
      }}
      onDoubleClick={(e) => !onBar(e) && nat && fit(nat)}
    >
      <button className="icon-btn lightbox-close" title="닫기" aria-label="닫기" onClick={onClose}><Icon name="close" size={14} /></button>
      <div
        ref={body}
        className="mermaid-zoom-body"
        style={view && nat ? { width: nat.w, height: nat.h, transform: `translate(${view.x}px, ${view.y}px) scale(${view.s})` } : { visibility: 'hidden' }}
        dangerouslySetInnerHTML={{ __html: html }}
      />
    </div>
  )
}

/** 카드의 확대/코드 보기 버튼 처리. 확대 창(modal)은 호출한 쪽이 그린다. 버튼을 눌렀으면 true를 돌려준다. */
export function useMermaidCards(): { onCardClick(e: MouseEvent): boolean; modal: ReactNode } {
  const [zoom, setZoom] = useState<string>()
  useEffect(() => {
    if (zoom === undefined) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setZoom(undefined)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [zoom])
  const onCardClick = (e: MouseEvent): boolean => {
    const btn = (e.target as HTMLElement).closest<HTMLElement>('button[data-act]')
    const card = btn?.closest<HTMLElement>('.mermaid-card')
    if (!btn || !card) return false
    if (btn.dataset.act === 'code') card.classList.toggle('show-code')
    else setZoom(card.querySelector('.mermaid-block')?.innerHTML)
    return true
  }
  const modal = zoom !== undefined && (
    <div className="backdrop" onClick={() => setZoom(undefined)}>
      <MermaidZoom html={zoom} onClose={() => setZoom(undefined)} />
    </div>
  )
  return { onCardClick, modal }
}

/** 말풍선 안 mermaid 다이어그램 한 개 */
export function MermaidView({ code, dark }: { code: string; dark: boolean }) {
  const ref = useRef<HTMLDivElement>(null)
  const html = useMemo(() => `<pre class="mermaid-src"><code>${escapeHtml(code)}</code></pre>`, [code])
  const { onCardClick, modal } = useMermaidCards()
  useEffect(() => {
    let alive = true
    const root = ref.current
    if (root) renderMermaidBlocks([...root.querySelectorAll<HTMLElement>('pre.mermaid-src')], dark, () => alive)
    return () => {
      alive = false
    }
  }, [html, dark])
  return (
    <>
      <div key={dark ? 'dark' : 'light'} ref={ref} className="md msg-mermaid" onClick={onCardClick} dangerouslySetInnerHTML={{ __html: html }} />
      {modal}
    </>
  )
}
