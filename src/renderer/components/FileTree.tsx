import { useEffect, useState, type ReactNode } from 'react'
import type { Actor, AgentMeta, FileMark, FileNode } from '../../shared/types'
import { actorKey, actorLabel, EXTERNAL_ACTOR } from '../../core/actor'
import { promptSender } from '../../core/promptSender'
import { formatAgo, formatWhen } from '../format'
import { lastMarkRows } from '../treeMarks'
import { Icon } from './Icons'
import { Initials } from './Initials'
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
  // 작업 열: 작업 중(깜빡임) + 마지막 작업 위치(정적). 같은 에이전트는 한 번만 표시
  const renderWork = (rel: string, workers: Actor[]): { avatars: ReactNode; tip: TipLine[] } => {
    const lasts = (lastRows.get(rel) ?? []).filter((e) => !workers.some((w) => actorKey(w) === actorKey(e)))
    const avatars = [
      ...workers.map((w) => <span key={actorKey(w)} className="worker-avatar working"><Initials name={w.sub ?? w.agentName} colorOf={w.agentName} /></span>),
      ...lasts.map((e) => <span key={actorKey(e)} className="worker-avatar last"><Initials name={e.sub ?? e.agentName} colorOf={e.agentName} /></span>)
    ]
    const tip: TipLine[] = [
      ...workers.map((w) => ({ title: actorLabel(w), sub: '작업 중' })),
      ...lasts.map((e) => ({ title: actorLabel(e), sub: `마지막 작업 · ${formatWhen(e.at)}${e.rel === rel ? '' : ` · ${e.rel}`}` }))
    ]
    return { avatars, tip }
  }

  let rowNo = 0 // 보이는 행 순서(줄무늬용)
  const stripe = (): string => (rowNo++ % 2 ? ' alt' : '')
  const renderNodes = (nodes: FileNode[], depth: number): ReactNode =>
    nodes.map((n) => {
      const indent = { paddingLeft: 4 + depth * 12 }
      if (n.isDir) {
        const open = expanded.has(n.rel)
        const dirWork = renderWork(n.rel, [])
        return (
          <div key={n.rel}>
            <div className={`tree-row dir${stripe()}`} style={indent} onClick={() => toggle(n.rel)}>
              <Tip className="tree-left" lines={dirWork.tip}>{dirWork.avatars}</Tip>
              <span className="tree-name">
                <span className={open ? 'caret open' : 'caret'}><Icon name="chevron" size={11} /></span>
                <Icon name="folder" size={13} />
                <span className="name-text">{n.name}</span>
              </span>
              <span className="tree-right" />
            </div>
            {open && renderNodes(n.children ?? [], depth + 1)}
          </div>
        )
      }
      const mark = marks[n.rel]
      const fileWork = renderWork(n.rel, mark?.workers ?? [])
      const hasLast = mark?.lastBy !== undefined && mark.lastAt !== undefined
      return (
        <div key={n.rel} className={`${n.rel === activeRel ? 'tree-row active' : 'tree-row'}${stripe()}`} style={indent} onClick={() => onOpen(n.rel)} title={n.rel}>
          <Tip className="tree-left" lines={fileWork.tip}>{fileWork.avatars}</Tip>
          <span className="tree-name">
            <Icon name="file" size={13} />
            <span className="name-text">{n.name}</span>
          </span>
          <Tip
            className="tree-right"
            lines={hasLast ? [{ title: mark.lastBy === EXTERNAL_ACTOR ? '에이전트 밖에서 수정됨' : actorLabel({ agentName: mark.lastBy!, sub: mark.lastSub }), sub: `수정 · ${formatWhen(mark.lastAt!)}` }] : []}
          >
            {hasLast && (
              <>
                {mark.lastBy === EXTERNAL_ACTOR ? (
                  <span className="worker-avatar solid"><Icon name="user" size={12} /></span>
                ) : (
                  (() => {
                    // 서브에이전트는 목록(이번 실행)에 아직 있어야 '있음'. 끝나서 지워졌으면 저장된 이름·부모로만 표시(흐리게)
                    const found = agents.some((a) => a.name === mark.lastBy && (mark.lastSub === undefined || a.subagents.some((s) => promptSender(s, '서브에이전트') === mark.lastSub)))
                    return (
                      <span className={found ? 'worker-avatar solid' : 'worker-avatar solid gone'}>
                        <Initials name={mark.lastSub ?? mark.lastBy!} colorOf={mark.lastBy} />
                      </span>
                    )
                  })()
                )}
                <span className="ago">{formatAgo(mark.lastAt!, now)}</span>
              </>
            )}
          </Tip>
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
      </div>
      <div className="tree">
        {renderNodes(tree, 0)}
      </div>
    </aside>
  )
}
