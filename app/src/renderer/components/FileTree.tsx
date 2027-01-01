import { useEffect, useState, type DragEvent, type MouseEvent, type ReactNode } from 'react'
import type { AgentMeta, FileMark, FileNode } from '../../shared/types'
import { visibleActiveRel } from '../treeActive'
import { lastMarkRows, latestMarkUnder } from '../treeMarks'
import { Icon } from './Icons'
import { LastCell, WorkCell } from './tree/MarkCells'
import { NameInput } from './tree/NameInput'
import { TreeMenu } from './tree/TreeMenu'
import { useTreeActions } from './tree/useTreeActions'
import { useTreeData } from './tree/useTreeData'
import { useTreeDrag } from './tree/useTreeDrag'
import { useTreeSelection } from './tree/useTreeSelection'

interface Props {
  agents: AgentMeta[]
  marks: Record<string, FileMark>
  version: number
  now: number
  activeRel: string | undefined
  /** 대화 탭을 보는 동안은 선택 표시를 숨긴다 */
  showSelection: boolean
  /** 파일 탭을 직접 고를 때마다 늘어난다: 바뀌면 디렉토리 선택(다중 포함)을 푼다 */
  tabPickSeq: number
  hasProject: boolean
  onOpen(rel: string): void
  /** rel 또는 그 아래에 저장하지 않은 변경이 있는 열린 파일이 있는지 */
  hasDirtyUnder(rel: string): boolean
  /** 이름 바꾸기·이동으로 경로가 바뀜(폴더면 아래 전체) */
  onMoved(from: string, to: string): void
  onRemoved(rel: string): void
}

interface Menu {
  x: number
  y: number
  target?: FileNode
}

/** 오른쪽 파일 디렉토리: 선택(Ctrl·Shift), 우클릭 메뉴, 끌어서 이동, 이름 입력. 행의 작업·수정 칸은 tree/MarkCells */
export function FileTree({ agents, marks, version, now, activeRel, showSelection, tabPickSeq, hasProject, onOpen, hasDirtyUnder, onMoved, onRemoved }: Props) {
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [menu, setMenu] = useState<Menu>()
  /** 폴더·빈 곳을 눌러 해제한 열린 파일 선택 표시(다른 파일이 열리면 풀린다. 열린 탭은 그대로) */
  const [clearedActive, setClearedActive] = useState(false)
  const visible: string[] = [] // 보이는 행 순서(렌더 중 채움, Shift 범위 선택용)

  const tree = useTreeData(hasProject, version, expanded)

  useEffect(() => setClearedActive(false), [activeRel])
  const { selected, select, targetsOf, selectOnly, clearSelection } = useTreeSelection(tabPickSeq)
  const { edit, setEdit, clip, setClip, startNew, submitNew, submitRename, moveTo, paste, remove } = useTreeActions({ setExpanded, clearSelection, hasDirtyUnder, onMoved, onRemoved })
  const { dropDir, dragStart, dragEnd, dragOver, drop, dragLeave } = useTreeDrag({ targetsOf, selected, selectOnly, onDrop: (rels, dir) => void moveTo(rels, dir, true) })

  const toggle = (rel: string): void =>
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(rel)) next.delete(rel)
      else next.add(rel)
      return next
    })
  const openMenu = (e: MouseEvent, target?: FileNode): void => {
    e.preventDefault()
    e.stopPropagation()
    setEdit(undefined)
    setMenu({ x: e.clientX, y: e.clientY, target })
  }

  // ---------- 표시 ----------

  const lastRows = lastMarkRows(tree, expanded, marks)
  let rowNo = 0 // 보이는 행 순서(줄무늬용)
  const stripe = (): string => (rowNo++ % 2 ? ' alt' : '')
  const newRow = (parent: string, depth: number): ReactNode =>
    edit?.kind === 'new' &&
    edit.parent === parent && (
      <div className={`tree-row editing${stripe()}`} style={{ paddingLeft: 4 + depth * 12 }}>
        <span className="tree-left" />
        <span className="tree-name">
          <Icon name={edit.isDir ? 'folder' : 'file'} size={13} />
          <NameInput initial="" isDir={edit.isDir} onSubmit={(name) => void submitNew(parent, edit.isDir, name)} onCancel={() => setEdit(undefined)} />
        </span>
        <span className="tree-right" />
      </div>
    )
  const nameCell = (n: FileNode): ReactNode =>
    edit?.kind === 'rename' && edit.rel === n.rel ? (
      <NameInput initial={n.name} isDir={n.isDir} onSubmit={(name) => void submitRename(n, name)} onCancel={() => setEdit(undefined)} />
    ) : (
      <span className="name-text">{n.name}</span>
    )
  const renderNodes = (nodes: FileNode[], depth: number, parent: string): ReactNode => (
    <>
      {newRow(parent, depth)}
      {nodes.map((n) => renderNode(n, depth))}
    </>
  )
  const renderNode = (n: FileNode, depth: number): ReactNode => {
    const indent = { paddingLeft: 4 + depth * 12 }
    visible.push(n.rel)
    const ctx = (menu?.target?.rel === n.rel ? ' ctx' : '') + (showSelection && selected.has(n.rel) ? ' sel' : '')
    const drag = edit?.kind === 'rename' && edit.rel === n.rel ? {} : { draggable: true, onDragStart: (e: DragEvent) => dragStart(e, n), onDragEnd: dragEnd }
    if (n.isDir) {
      const open = expanded.has(n.rel)
      const dirMark = marks[n.rel]
      return (
        <div key={n.rel}>
          <div className={`tree-row dir${ctx}${dropDir === n.rel ? ' drop' : ''}${stripe()}`} style={indent} {...drag} onDragOver={(e) => dragOver(e, n.rel)} onDrop={(e) => drop(e, n.rel)} onClick={(e) => { if (!select(e, n.rel, visible)) { toggle(n.rel); setClearedActive(true) } }} onContextMenu={(e) => openMenu(e, n)}>
            <WorkCell rel={n.rel} workers={dirMark?.workers ?? []} lasts={lastRows.get(n.rel) ?? []} agents={agents} />
            <span className="tree-name">
              <span className={open ? 'caret open' : 'caret'}><Icon name="chevron" size={11} /></span>
              <Icon name="folder" size={13} />
              {nameCell(n)}
            </span>
            <LastCell mark={open ? dirMark : latestMarkUnder(n, marks) ?? dirMark} now={now} agents={agents} />
          </div>
          {open && renderNodes(n.children ?? [], depth + 1, n.rel)}
        </div>
      )
    }
    const mark = marks[n.rel]
    return (
      <div key={n.rel} className={`${n.rel === visibleActiveRel(activeRel, clearedActive) ? 'tree-row active' : 'tree-row'}${ctx}${stripe()}`} style={indent} {...drag} onDragOver={(e) => e.stopPropagation()} onClick={(e) => { if (!select(e, n.rel, visible)) { setClearedActive(false); onOpen(n.rel) } }} onContextMenu={(e) => openMenu(e, n)} title={n.rel}>
        <WorkCell rel={n.rel} workers={mark?.workers ?? []} lasts={lastRows.get(n.rel) ?? []} agents={agents} />
        <span className="tree-name">
          <Icon name="file" size={13} />
          {nameCell(n)}
        </span>
        <LastCell mark={mark} now={now} agents={agents} />
      </div>
    )
  }

  return (
    <aside className="right">
      <h3>파일 디렉토리</h3>
      <div className="tree-legend">
        <span>작업</span>
        <span>파일</span>
        <span className="end">수정</span>
      </div>
      <div className={dropDir === '' ? 'tree drop' : 'tree'} onClick={(e) => { if (e.target === e.currentTarget) { clearSelection(); setClearedActive(true) } }} onDragOver={(e) => dragOver(e, '')} onDrop={(e) => drop(e, '')} onDragLeave={dragLeave} onContextMenu={(e) => hasProject && openMenu(e)}>
        {renderNodes(tree, 0, '')}
      </div>
      {menu && (
        <TreeMenu
          x={menu.x}
          y={menu.y}
          target={menu.target}
          canPaste={!!clip}
          onClose={() => setMenu(undefined)}
          onNew={(isDir) => startNew(menu.target, isDir)}
          onClip={(target, cut) => setClip({ rels: targetsOf(target.rel), cut })}
          onPaste={() => void paste(menu.target)}
          onRename={(target) => setEdit({ kind: 'rename', rel: target.rel })}
          onRemove={(target) => void remove(targetsOf(target.rel))}
        />
      )}
    </aside>
  )
}
