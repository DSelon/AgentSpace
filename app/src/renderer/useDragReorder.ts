import { useEffect, useRef, useState, type PointerEvent } from 'react'
import { dragOrder } from '../core/agentOrder'
import { trackPointer } from './trackPointer'

/**
 * 목록 행을 끌어 순서를 바꾸는 공용 로직(에이전트 목록, 프로젝트 드롭다운, 계정 목록).
 * start는 행 본문에서 누르기를 시작해 4px 넘게 움직여야 끌기로 본다. ignore에 맞는 요소(버튼·입력 등)에서 시작한 누르기는 제외한다.
 * startFromHandle은 끌기 손잡이용으로, 누르는 즉시 끌기다.
 * 순서가 바뀌면 DOM 노드가 이동하므로 이동/종료는 window에서 받는다. 저장에 실패하면 표시 순서를 되돌린다.
 */
export function useDragReorder(savedIds: string[], save: (ids: string[]) => Promise<unknown>, onError: (e: Error) => void, ignore = 'button, input') {
  const [order, setOrder] = useState<string[]>() // 드래그 중/저장 반영 전의 표시 순서
  const [dragId, setDragId] = useState<string>()
  const rows = useRef(new Map<string, HTMLElement>())
  const justDragged = useRef(false)
  const saved = savedIds.join(',')

  useEffect(() => {
    if (!dragId && order?.join(',') === saved) setOrder(undefined)
  }, [saved, order, dragId])

  const rowRef = (id: string) => (el: HTMLElement | null): void => {
    if (el) rows.current.set(id, el)
    else rows.current.delete(id)
  }

  /** startY에서 slack px 넘게 움직이면 끌기를 시작한다(0이면 바로 시작) */
  const follow = (id: string, startY: number, slack: number): void => {
    let current = [...savedIds]
    let dragging = false
    const begin = (): void => {
      dragging = true
      setDragId(id)
      setOrder(current)
    }
    if (slack === 0) begin()
    const move = (ev: globalThis.PointerEvent): void => {
      if (!dragging) {
        if (Math.abs(ev.clientY - startY) < slack) return
        begin()
      }
      const mids = new Map<string, number>()
      for (const o of current) {
        const r = rows.current.get(o)?.getBoundingClientRect()
        if (r) mids.set(o, r.top + r.height / 2)
      }
      const next = dragOrder(current, id, mids, ev.clientY)
      if (next.join(',') !== current.join(',')) {
        current = next
        setOrder(next)
      }
    }
    trackPointer(move, () => {
      if (!dragging) return
      justDragged.current = true
      setTimeout(() => { justDragged.current = false })
      setDragId(undefined)
      if (current.join(',') !== saved) save(current).catch((e: Error) => { setOrder(undefined); onError(e) })
    })
  }

  const start = (e: PointerEvent<HTMLElement>, id: string): void => {
    if (e.button !== 0 || (e.target as HTMLElement).closest(ignore)) return
    follow(id, e.clientY, 4)
  }

  const startFromHandle = (e: PointerEvent<HTMLElement>, id: string): void => {
    e.preventDefault() // 드래그 중 텍스트 선택 방지
    follow(id, e.clientY, 0)
  }

  return { order, dragId, rowRef, start, startFromHandle, wasDragged: () => justDragged.current }
}
