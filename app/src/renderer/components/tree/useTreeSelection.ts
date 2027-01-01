import { useEffect, useRef, useState, type MouseEvent } from 'react'
import { topLevel } from '../../paths'
import { tabPickChanged } from '../../treeActive'

/** 파일 디렉토리의 선택(Ctrl·Shift 다중 선택). 파일 탭을 직접 고르면(tabPickSeq 변화) 푼다 */
export function useTreeSelection(tabPickSeq: number) {
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const anchor = useRef<string | undefined>(undefined)

  const seenTabPick = useRef(tabPickSeq)
  useEffect(() => {
    if (!tabPickChanged(seenTabPick.current, tabPickSeq)) return
    seenTabPick.current = tabPickSeq
    setSelected(new Set())
    anchor.current = undefined
  }, [tabPickSeq])

  /** 행 클릭. visible은 보이는 행 순서(Shift 범위 선택용). 여러 개를 고르는 클릭(Ctrl·Shift)이면 true(열기·펼치기를 하지 않는다) */
  const select = (e: MouseEvent, rel: string, visible: string[]): boolean => {
    if (e.shiftKey && anchor.current && visible.includes(anchor.current)) {
      const a = visible.indexOf(anchor.current)
      const b = visible.indexOf(rel)
      setSelected(new Set(visible.slice(Math.min(a, b), Math.max(a, b) + 1)))
      return true
    }
    if (e.ctrlKey || e.metaKey) {
      anchor.current = rel
      setSelected((prev) => {
        const next = new Set(prev)
        if (next.has(rel)) next.delete(rel)
        else next.add(rel)
        return next
      })
      return true
    }
    anchor.current = rel
    setSelected(new Set([rel]))
    return false
  }
  /** 우클릭·드래그의 대상: 선택된 항목을 누르면 선택 전체, 아니면 그 항목만 */
  const targetsOf = (rel: string): string[] => (selected.has(rel) ? topLevel([...selected]) : [rel])
  const selectOnly = (rel: string): void => setSelected(new Set([rel]))
  const clearSelection = (): void => setSelected(new Set())

  return { selected, select, targetsOf, selectOnly, clearSelection }
}
