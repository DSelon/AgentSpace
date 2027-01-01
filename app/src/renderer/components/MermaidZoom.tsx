import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { centered, fitScale, wheelFactor, zoomAt, type View } from '../../core/imageZoom'
import { Icon } from './Icons'

const ZOOM_MARGIN = 48
const ZOOM_FIT_MAX = 2
type Size = { w: number; h: number }

/** 확대 창: 처음엔 도식 전체가 보이게 맞추고, 휠 Up은 확대·Down은 축소(커서 기준), 드래그로 이동, 더블클릭으로 맞춤 복귀 */
export function MermaidZoom({ html, onClose }: { html: string; onClose(): void }) {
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
