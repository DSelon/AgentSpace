import { useRef, useState, type DragEvent } from 'react'
import { underPath } from '../../paths'
import type { FileNode } from '../../../shared/types'

interface Options {
  /** 끌기를 시작한 항목이 선택에 들어 있는지에 따라 함께 옮길 경로들 */
  targetsOf(rel: string): string[]
  selected: Set<string>
  selectOnly(rel: string): void
  /** rels를 dir 폴더('' 이면 루트)로 옮긴다 */
  onDrop(rels: string[], dir: string): void
}

/** 파일 디렉토리에서 끌어서 이동. dropDir은 놓일 폴더('' 이면 빈 곳=루트) */
export function useTreeDrag({ targetsOf, selected, selectOnly, onDrop }: Options) {
  const [dropDir, setDropDir] = useState<string>()
  const dragRels = useRef<string[]>([])

  const canDrop = (dir: string): boolean => dragRels.current.length > 0 && !dragRels.current.some((r) => underPath(dir, r))
  const dragStart = (e: DragEvent, n: FileNode): void => {
    const rels = targetsOf(n.rel)
    if (!selected.has(n.rel)) selectOnly(n.rel)
    dragRels.current = rels
    e.dataTransfer.effectAllowed = 'move'
    e.dataTransfer.setData('text/plain', rels.join('\n'))
  }
  const dragEnd = (): void => {
    dragRels.current = []
    setDropDir(undefined)
  }
  const dragOver = (e: DragEvent, dir: string): void => {
    e.stopPropagation()
    if (!canDrop(dir)) return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'move'
    setDropDir(dir)
  }
  const drop = (e: DragEvent, dir: string): void => {
    e.preventDefault()
    e.stopPropagation()
    const rels = dragRels.current
    dragEnd()
    if (rels.length > 0 && !rels.some((r) => underPath(dir, r))) onDrop(rels, dir)
  }
  /** 트리 바깥으로 나가면 놓일 곳 표시를 지운다 */
  const dragLeave = (e: DragEvent): void => {
    if (e.currentTarget === e.target) setDropDir(undefined)
  }

  return { dropDir, dragStart, dragEnd, dragOver, drop, dragLeave }
}
