import { useCallback, useEffect, useRef, useState } from 'react'
import { centered, fitScale, zoomAt, type View } from '../../core/imageZoom'
import { Icon } from './Icons'

type Size = { w: number; h: number }

/** 사진 보기: 휠·버튼으로 확대/축소, 맞춤·원래 크기 복귀, 드래그로 이동 */
export function ImageViewer({ src, alt, onError }: { src: string; alt: string; onError(): void }) {
  const box = useRef<HTMLDivElement>(null)
  const [nat, setNat] = useState<Size>()
  const [view, setView] = useState<View>()
  // 사용자가 건드리기 전(맞춤 상태)에는 창 크기가 바뀌면 다시 맞춘다
  const fitMode = useRef(true)
  const drag = useRef<{ id: number; x: number; y: number; vx: number; vy: number } | undefined>(undefined)
  const [dragging, setDragging] = useState(false)

  const size = useCallback((): Size => ({ w: box.current?.clientWidth ?? 0, h: box.current?.clientHeight ?? 0 }), [])
  const fit = useCallback(
    (n: Size) => {
      const b = size()
      fitMode.current = true
      setView(centered(b, n, fitScale(b, n)))
    },
    [size]
  )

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
      setView((v) => v && zoomAt(v, Math.exp(-e.deltaY * 0.0015), e.clientX - r.left, e.clientY - r.top))
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [])

  const zoomBy = (factor: number): void => {
    const b = size()
    fitMode.current = false
    setView((v) => v && zoomAt(v, factor, b.w / 2, b.h / 2))
  }
  const actual = (): void => {
    if (!nat) return
    fitMode.current = false
    setView(centered(size(), nat, 1))
  }
  const onBar = (e: { target: EventTarget }): boolean => (e.target as HTMLElement).closest('.zoom-bar') !== null

  return (
    <div
      ref={box}
      className={dragging ? 'media-view zoomable dragging' : 'media-view zoomable'}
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
      onDoubleClick={(e) => {
        if (!onBar(e) && nat) fit(nat)
      }}
    >
      <img
        src={src}
        alt={alt}
        draggable={false}
        style={view && nat ? { width: nat.w, height: nat.h, transform: `translate(${view.x}px, ${view.y}px) scale(${view.s})` } : { visibility: 'hidden' }}
        onLoad={(e) => {
          const n = { w: e.currentTarget.naturalWidth || 1, h: e.currentTarget.naturalHeight || 1 }
          setNat(n)
          fit(n)
        }}
        onError={onError}
      />
      <div className="zoom-bar">
        <button className="icon-btn" title="축소" aria-label="축소" onClick={() => zoomBy(1 / 1.25)}><Icon name="zoomOut" /></button>
        <span className="zoom-pct">{view ? `${Math.round(view.s * 100)}%` : ''}</span>
        <button className="icon-btn" title="확대" aria-label="확대" onClick={() => zoomBy(1.25)}><Icon name="zoomIn" /></button>
        <button className="icon-btn" title="맞춤" aria-label="맞춤" onClick={() => nat && fit(nat)}><Icon name="fit" /></button>
        <button className="icon-btn zoom-actual" title="원래 크기 (100%)" aria-label="원래 크기" onClick={actual}>1:1</button>
      </div>
    </div>
  )
}
