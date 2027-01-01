import { useEffect, useRef, useState, type PointerEvent } from 'react'
import { CENTER_MIN, EDGE_DEFAULT, EDGE_MIN, clampEdge, fitSizes, resolveLayout, type PanelEdge } from '../core/panelSizes'
import type { PanelSizes, Snapshot } from '../shared/types'
import { trackPointer } from './trackPointer'

/**
 * 영역 배치: 자동이면 창 가로세로 비율로 가로/세로 결정. 영역 크기는 끌어서 조정(live)하고 놓으면 설정에 저장한다.
 * bodyRef는 영역들을 담는 .body에, resizers는 그 안에 둔다. snap을 받기 전에는 undefined.
 */
export function usePanelLayout(snap: Snapshot | null) {
  const bodyRef = useRef<HTMLDivElement>(null)
  const [win, setWin] = useState({ w: window.innerWidth, h: window.innerHeight })
  const [bodySize, setBodySize] = useState({ w: 0, h: 0 })
  const [live, setLive] = useState<PanelSizes>({})
  useEffect(() => {
    const onResize = (): void => setWin({ w: window.innerWidth, h: window.innerHeight })
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])
  const savedSizes = JSON.stringify(snap?.settings.panelSizes ?? {})
  useEffect(() => setLive({}), [savedSizes]) // 저장값이 반영되면 드래그 중 임시 값은 버린다
  const hasBody = !!snap
  useEffect(() => {
    const el = bodyRef.current
    if (!el) return
    const ro = new ResizeObserver(() => setBodySize({ w: el.clientWidth, h: el.clientHeight }))
    ro.observe(el)
    setBodySize({ w: el.clientWidth, h: el.clientHeight })
    return () => ro.disconnect()
  }, [hasBody])

  if (!snap) return undefined

  const layout = resolveLayout(snap.settings.layout, win.w, win.h)
  const horizontal = layout === 'horizontal'
  const [e0, e1]: [PanelEdge, PanelEdge] = horizontal ? ['left', 'right'] : ['top', 'bottom']
  const want = (e: PanelEdge): number => live[e] ?? snap.settings.panelSizes[e] ?? EDGE_DEFAULT[e]
  const total = horizontal ? bodySize.w : bodySize.h
  const [size0, size1] = total > 0 ? fitSizes(total, [want(e0), want(e1)], [EDGE_MIN[e0], EDGE_MIN[e1]], CENTER_MIN[layout]) : [want(e0), want(e1)]
  const sizes: Record<PanelEdge, number> = { left: 0, right: 0, top: 0, bottom: 0, [e0]: size0, [e1]: size1 }
  const bodyStyle = horizontal ? { gridTemplateColumns: `${size0}px minmax(0, 1fr) ${size1}px` } : { gridTemplateRows: `${size0}px minmax(0, 1fr) ${size1}px` }

  const commitSize = (edge: PanelEdge, value: number | undefined): void => {
    const next = { ...snap.settings.panelSizes, [edge]: value }
    setLive((l) => ({ ...l, [edge]: value ?? EDGE_DEFAULT[edge] }))
    void window.api.setSettings({ panelSizes: next })
  }
  const startResize = (e: PointerEvent<HTMLElement>, edge: PanelEdge): void => {
    if (e.button !== 0) return
    e.preventDefault() // 드래그 중 텍스트 선택 방지
    const start = horizontal ? e.clientX : e.clientY
    const startSize = sizes[edge]
    const other = sizes[edge === e0 ? e1 : e0]
    const sign = edge === 'left' || edge === 'top' ? 1 : -1
    const compute = (ev: globalThis.PointerEvent): number =>
      clampEdge(edge, startSize + sign * ((horizontal ? ev.clientX : ev.clientY) - start), total, other, CENTER_MIN[layout])
    let moved = false
    document.body.classList.add(horizontal ? 'resizing-col' : 'resizing-row')
    const move = (ev: globalThis.PointerEvent): void => {
      moved = true
      setLive((l) => ({ ...l, [edge]: compute(ev) }))
    }
    trackPointer(move, (ev) => {
      document.body.classList.remove('resizing-col', 'resizing-row')
      if (moved) commitSize(edge, compute(ev)) // 끌지 않은 클릭은 저장하지 않는다(창이 좁아 줄어든 크기가 저장되는 것 방지)
    })
  }
  const resizer = (edge: PanelEdge) => {
    // 위아래 배치에서는 핸들(6px)을 패널 안쪽에 둬 가운데 영역(편집기)의 스크롤바를 덮지 않는다.
    const inset = horizontal ? 3 : 6
    const pos = edge === 'left' || edge === 'top' ? { [horizontal ? 'left' : 'top']: sizes[edge] - inset } : { [horizontal ? 'right' : 'bottom']: sizes[edge] - inset }
    return <div className={`resizer ${horizontal ? 'col' : 'row'}`} style={pos} onPointerDown={(e) => startResize(e, edge)} onDoubleClick={() => commitSize(edge, undefined)} title="끌어서 크기 조정 · 더블클릭: 기본 크기" />
  }

  return {
    bodyRef,
    layout,
    bodyStyle,
    resizers: (
      <>
        {resizer(e0)}
        {resizer(e1)}
      </>
    )
  }
}
