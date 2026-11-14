import { useEffect, useState, type ReactNode } from 'react'
import type { FileMark, FileNode } from '../../shared/types'
import { formatWhen } from '../format'

interface Props {
  marks: Record<string, FileMark>
  version: number
  activeRel: string | undefined
  hasProject: boolean
  onOpen(rel: string): void
}

export function FileTree({ marks, version, activeRel, hasProject, onOpen }: Props) {
  const [tree, setTree] = useState<FileNode[]>([])
  const [expanded, setExpanded] = useState<Set<string>>(new Set())

  useEffect(() => {
    if (!hasProject) {
      setTree([])
      return
    }
    void window.api.fileTree().then(setTree)
  }, [version, hasProject])

  const toggle = (rel: string): void =>
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(rel)) next.delete(rel)
      else next.add(rel)
      return next
    })

  const renderNodes = (nodes: FileNode[], depth: number): ReactNode =>
    nodes.map((n) => {
      if (n.isDir) {
        const open = expanded.has(n.rel)
        return (
          <div key={n.rel}>
            <div className="tree-row dir" style={{ paddingLeft: 6 + depth * 14 }} onClick={() => toggle(n.rel)}>
              <span className="tree-left" />
              <span className="tree-name">{open ? '▾' : '▸'} {n.name}</span>
              <span className="tree-right" />
            </div>
            {open && renderNodes(n.children ?? [], depth + 1)}
          </div>
        )
      }
      const mark = marks[n.rel]
      return (
        <div key={n.rel} className={n.rel === activeRel ? 'tree-row active' : 'tree-row'} style={{ paddingLeft: 6 + depth * 14 }} onClick={() => onOpen(n.rel)}>
          <span className="tree-left" title="작업 중인 에이전트">{mark?.workers.join(', ')}</span>
          <span className="tree-name">{n.name}</span>
          <span className="tree-right" title="마지막 수정">
            {mark?.lastBy !== undefined && mark.lastAt !== undefined ? `${mark.lastBy} · ${formatWhen(mark.lastAt)}` : ''}
          </span>
        </div>
      )
    })

  return (
    <aside className="right">
      <h3>파일 디렉토리</h3>
      <div className="tree-legend">
        <span>작업 중</span>
        <span>파일</span>
        <span>마지막 수정</span>
      </div>
      <div className="tree">
        {renderNodes(tree, 0)}
        {hasProject && tree.length === 0 && <div className="muted pad">파일이 없습니다.</div>}
        {!hasProject && <div className="muted pad">프로젝트를 선택하세요.</div>}
      </div>
    </aside>
  )
}
