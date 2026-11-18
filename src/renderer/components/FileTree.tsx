import { useEffect, useState, type ReactNode } from 'react'
import type { AgentMeta, FileMark, FileNode } from '../../shared/types'
import { EXTERNAL_ACTOR } from '../../core/actor'
import { formatAgo, formatWhen } from '../format'
import { lastMarkRows } from '../treeMarks'
import { Icon } from './Icons'
import { Tip, type TipLine } from './Tooltip'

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
  const renderLasts = (rel: string): { avatars: ReactNode; tip: TipLine[] } => {
    const entries = lastRows.get(rel) ?? []
    const avatars = entries.map((e) => {
      const av = agents.find((a) => a.name === e.agentName)?.avatar
      return <span key={e.agentName} className="worker-avatar last">{av ? <span className="emoji">{av}</span> : <Icon name="bot" size={13} />}</span>
    })
    const tip = entries.map((e) => ({ title: e.agentName, sub: `마지막 작업 · ${formatWhen(e.at)}${e.rel === rel ? '' : ` · ${e.rel}`}` }))
    return { avatars, tip }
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
              <Tip className="tree-last" lines={dirLasts.tip}>{dirLasts.avatars}</Tip>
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
          <Tip
            className="tree-right"
            lines={hasLast ? [{ title: mark.lastBy === EXTERNAL_ACTOR ? '에이전트 밖에서 수정됨' : mark.lastBy!, sub: `수정 · ${formatWhen(mark.lastAt!)}` }] : []}
          >
            {hasLast && (
              <>
                {mark.lastBy === EXTERNAL_ACTOR ? (
                  <span className="worker-avatar solid"><Icon name="user" size={12} /></span>
                ) : (
                  (() => {
                    const found = agents.find((a) => a.name === mark.lastBy)
                    return (
                      <span className={found ? 'worker-avatar solid' : 'worker-avatar solid gone'}>
                        {found?.avatar ? <span className="emoji">{found.avatar}</span> : <Icon name="bot" size={13} />}
                      </span>
                    )
                  })()
                )}
                <span className="ago">{formatAgo(mark.lastAt!, now)}</span>
              </>
            )}
          </Tip>
          <Tip className="tree-last" lines={fileLasts.tip}>{fileLasts.avatars}</Tip>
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
      </div>
    </aside>
  )
}
