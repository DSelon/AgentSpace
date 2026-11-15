import { useEffect, useState, type ReactNode } from 'react'
import type { AgentMeta, FileMark, FileNode } from '../../shared/types'
import { formatAgo, formatWhen } from '../format'
import { lastMarkRows } from '../treeMarks'
import { Icon } from './Icons'

interface Props {
  agents: AgentMeta[]
  marks: Record<string, FileMark>
  version: number
  now: number
  activeRel: string | undefined
  hasProject: boolean
  onOpen(rel: string): void
}

export function FileTree({ agents, marks, version, now, activeRel, hasProject, onOpen }: Props) {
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

  const lastRows = lastMarkRows(tree, expanded, marks)
  const renderLasts = (rel: string): { avatars: ReactNode; title: string | undefined } => {
    const entries = lastRows.get(rel) ?? []
    const avatars = entries.map((e) => {
      const av = agents.find((a) => a.name === e.agentName)?.avatar
      return <span key={e.agentName} className="worker-avatar last">{av ? <span className="emoji">{av}</span> : <Icon name="bot" size={13} />}</span>
    })
    const title = entries.length
      ? entries.map((e) => `마지막 작업: ${e.agentName} (${formatWhen(e.at)})${e.rel === rel ? '' : ` ${e.rel}`}`).join('\n')
      : undefined
    return { avatars, title }
  }

  let rowNo = 0 // 보이는 행 순서(줄무늬용)
  const stripe = (): string => (rowNo++ % 2 ? ' alt' : '')
  const renderNodes = (nodes: FileNode[], depth: number): ReactNode =>
    nodes.map((n) => {
      const indent = { paddingLeft: 4 + depth * 12 }
      if (n.isDir) {
        const open = expanded.has(n.rel)
        const dirLasts = renderLasts(n.rel)
        return (
          <div key={n.rel}>
            <div className={`tree-row dir${stripe()}`} style={indent} onClick={() => toggle(n.rel)}>
              <span className="tree-left" />
              <span className="tree-name">
                <span className={open ? 'caret open' : 'caret'}><Icon name="chevron" size={11} /></span>
                <Icon name="folder" size={13} />
                <span className="name-text">{n.name}</span>
              </span>
              <span className="tree-right" />
              <span className="tree-last" title={dirLasts.title}>{dirLasts.avatars}</span>
            </div>
            {open && renderNodes(n.children ?? [], depth + 1)}
          </div>
        )
      }
      const mark = marks[n.rel]
      const workers = mark?.workers.join(', ') ?? ''
      const fileLasts = renderLasts(n.rel)
      const hasLast = mark?.lastBy !== undefined && mark.lastAt !== undefined
      return (
        <div key={n.rel} className={`${n.rel === activeRel ? 'tree-row active' : 'tree-row'}${stripe()}`} style={indent} onClick={() => onOpen(n.rel)} title={n.rel}>
          <span className="tree-left" title={workers ? `작업 중인 에이전트: ${workers}` : undefined}>
            {mark?.workers.map((w) => {
              const av = agents.find((a) => a.name === w)?.avatar
              return <span key={w} className="worker-avatar">{av ? <span className="emoji">{av}</span> : <Icon name="bot" size={13} />}</span>
            })}
          </span>
          <span className="tree-name">
            <Icon name="file" size={13} />
            <span className="name-text">{n.name}</span>
          </span>
          <span className="tree-right" title={hasLast ? `${mark.lastBy}가 ${formatWhen(mark.lastAt!)}에 수정` : undefined}>
            {hasLast && (
              <>
                <span className="ellipsis">{mark.lastBy}</span>
                <span className="ago">{formatAgo(mark.lastAt!, now)}</span>
              </>
            )}
          </span>
          <span className="tree-last" title={fileLasts.title}>{fileLasts.avatars}</span>
        </div>
      )
    })

  return (
    <aside className="right">
      <h3>파일 디렉토리</h3>
      <div className="tree-legend">
        <span>작업</span>
        <span>파일</span>
        <span className="end">수정</span>
        <span className="end">최근</span>
      </div>
      <div className="tree">
        {renderNodes(tree, 0)}
        {hasProject && tree.length === 0 && <div className="muted pad">—</div>}
        {!hasProject && <div className="muted pad">—</div>}
      </div>
    </aside>
  )
}
