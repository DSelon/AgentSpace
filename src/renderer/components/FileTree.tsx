import { useEffect, useRef, useState, type DragEvent, type MouseEvent, type ReactNode } from 'react'
import { stripIpcError } from '../../core/ipcError'
import type { AgentMeta, FileMark, FileNode } from '../../shared/types'
import { tabPickChanged, visibleActiveRel } from '../treeActive'
import { lastMarkRows, latestMarkUnder } from '../treeMarks'
import { useDialogs } from './Dialogs'
import { Icon, type IconName } from './Icons'
import { Popover } from './Popover'
import { LastCell, WorkCell } from './tree/MarkCells'
import { NameInput } from './tree/NameInput'
import { useTreeData } from './tree/useTreeData'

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

type Edit = { kind: 'new'; parent: string; isDir: boolean } | { kind: 'rename'; rel: string }
interface Menu {
  x: number
  y: number
  target?: FileNode
}
interface Clip {
  rels: string[]
  cut: boolean
}

const parentOf = (rel: string): string => (rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '')
const underPath = (r: string, rel: string): boolean => r === rel || r.startsWith(rel + '/')
const errText = (e: unknown): string => stripIpcError((e as Error).message)
/** 다른 선택 항목의 하위에 있는 항목은 뺀다(상위만 처리하면 하위도 함께 처리되므로) */
const topLevel = (rels: string[]): string[] => rels.filter((r) => !rels.some((o) => o !== r && underPath(r, o)))
const DIRTY_MSG = '저장하지 않은 변경이 있는 파일이 열려 있습니다. 저장한 뒤 다시 시도하세요.'

/** 오른쪽 파일 디렉토리: 선택(Ctrl·Shift), 우클릭 메뉴, 끌어서 이동, 이름 입력. 행의 작업·수정 칸은 tree/MarkCells */
export function FileTree({ agents, marks, version, now, activeRel, showSelection, tabPickSeq, hasProject, onOpen, hasDirtyUnder, onMoved, onRemoved }: Props) {
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [menu, setMenu] = useState<Menu>()
  const [edit, setEdit] = useState<Edit>()
  const [clip, setClip] = useState<Clip>()
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [dropDir, setDropDir] = useState<string>()
  /** 폴더·빈 곳을 눌러 해제한 열린 파일 선택 표시(다른 파일이 열리면 풀린다. 열린 탭은 그대로) */
  const [clearedActive, setClearedActive] = useState(false)
  const anchor = useRef<string | undefined>(undefined)
  const dragRels = useRef<string[]>([])
  const visible: string[] = [] // 보이는 행 순서(렌더 중 채움, Shift 범위 선택용)
  const { notify, ask } = useDialogs()

  const tree = useTreeData(hasProject, version, expanded)

  useEffect(() => setClearedActive(false), [activeRel])
  const seenTabPick = useRef(tabPickSeq)
  useEffect(() => {
    if (!tabPickChanged(seenTabPick.current, tabPickSeq)) return
    seenTabPick.current = tabPickSeq
    setSelected(new Set())
    anchor.current = undefined
  }, [tabPickSeq])

  const toggle = (rel: string): void =>
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(rel)) next.delete(rel)
      else next.add(rel)
      return next
    })
  const select = (e: MouseEvent, rel: string): boolean => {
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
  const expand = (rel: string): void => setExpanded((prev) => new Set(prev).add(rel))

  // ---------- 우클릭 메뉴 동작 ----------

  const attempt = async (fn: () => Promise<void>): Promise<void> => {
    try {
      await fn()
    } catch (e) {
      void notify(errText(e))
    }
  }
  const openMenu = (e: MouseEvent, target?: FileNode): void => {
    e.preventDefault()
    e.stopPropagation()
    setEdit(undefined)
    setMenu({ x: e.clientX, y: e.clientY, target })
  }
  /** 새 항목·붙여넣기가 들어갈 폴더: 폴더를 눌렀으면 그 폴더, 파일이면 그 파일이 있는 폴더, 빈 곳이면 프로젝트 루트 */
  const destDir = (target?: FileNode): string => (target ? (target.isDir ? target.rel : parentOf(target.rel)) : '')

  const startNew = (target: FileNode | undefined, isDir: boolean): void => {
    const parent = destDir(target)
    if (parent) expand(parent)
    setEdit({ kind: 'new', parent, isDir })
  }
  const submitNew = (parent: string, isDir: boolean, name: string): Promise<void> => {
    setEdit(undefined)
    return attempt(async () => {
      await window.api.createEntry(parent, name, isDir)
    })
  }
  const submitRename = (node: FileNode, name: string): Promise<void> => {
    setEdit(undefined)
    if (name === node.name) return Promise.resolve()
    return attempt(async () => {
      if (hasDirtyUnder(node.rel)) throw new Error(DIRTY_MSG)
      const to = await window.api.renameEntry(node.rel, name)
      setExpanded((prev) => new Set([...prev].map((r) => (underPath(r, node.rel) ? to + r.slice(node.rel.length) : r))))
      setClip((c) => (c && c.rels.some((r) => underPath(r, node.rel)) ? undefined : c))
      setSelected(new Set())
      onMoved(node.rel, to)
    })
  }
  const moveTo = (rels: string[], dir: string, cut: boolean): Promise<void> =>
    attempt(async () => {
      const list = topLevel(rels)
      if (cut && list.some((r) => hasDirtyUnder(r))) throw new Error(DIRTY_MSG)
      if (dir) expand(dir)
      for (const rel of list) {
        const to = await window.api.pasteEntry(rel, dir, cut)
        if (cut && to !== rel) {
          setExpanded((prev) => new Set([...prev].map((r) => (underPath(r, rel) ? to + r.slice(rel.length) : r))))
          onMoved(rel, to)
        }
      }
      setSelected(new Set())
    })
  const paste = (target?: FileNode): Promise<void> => {
    if (!clip) return Promise.resolve()
    const { rels, cut } = clip
    if (cut) setClip(undefined)
    return moveTo(rels, destDir(target), cut)
  }
  const remove = (rels: string[]): Promise<void> =>
    attempt(async () => {
      for (const rel of topLevel(rels)) {
        try {
          await window.api.deleteEntry(rel)
        } catch (e) {
          const again = await ask(`'${rel}'을(를) 휴지통으로 보낼 수 없습니다.\n${errText(e)}\n영구 삭제하면 되돌릴 수 없습니다. 영구 삭제할까요?`, { title: '영구 삭제', confirmLabel: '영구 삭제', danger: true })
          if (!again) continue
          await window.api.deleteEntry(rel, true)
        }
        setClip((c) => (c && c.rels.some((r) => underPath(r, rel)) ? undefined : c))
        onRemoved(rel)
      }
      setSelected(new Set())
    })

  // ---------- 드래그 앤 드롭 ----------

  const canDrop = (dir: string): boolean => dragRels.current.length > 0 && !dragRels.current.some((r) => underPath(dir, r))
  const dragStart = (e: DragEvent, n: FileNode): void => {
    const rels = targetsOf(n.rel)
    if (!selected.has(n.rel)) setSelected(new Set([n.rel]))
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
    if (rels.length > 0 && !rels.some((r) => underPath(dir, r))) void moveTo(rels, dir, true)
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
          <div className={`tree-row dir${ctx}${dropDir === n.rel ? ' drop' : ''}${stripe()}`} style={indent} {...drag} onDragOver={(e) => dragOver(e, n.rel)} onDrop={(e) => drop(e, n.rel)} onClick={(e) => { if (!select(e, n.rel)) { toggle(n.rel); setClearedActive(true) } }} onContextMenu={(e) => openMenu(e, n)}>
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
      <div key={n.rel} className={`${n.rel === visibleActiveRel(activeRel, clearedActive) ? 'tree-row active' : 'tree-row'}${ctx}${stripe()}`} style={indent} {...drag} onDragOver={(e) => e.stopPropagation()} onClick={(e) => { if (!select(e, n.rel)) { setClearedActive(false); onOpen(n.rel) } }} onContextMenu={(e) => openMenu(e, n)} title={n.rel}>
        <WorkCell rel={n.rel} workers={mark?.workers ?? []} lasts={lastRows.get(n.rel) ?? []} agents={agents} />
        <span className="tree-name">
          <Icon name="file" size={13} />
          {nameCell(n)}
        </span>
        <LastCell mark={mark} now={now} agents={agents} />
      </div>
    )
  }

  const item = (icon: IconName, label: string, run: () => void, opts?: { danger?: boolean; disabled?: boolean }): ReactNode => (
    <button className={opts?.danger ? 'opt tree-menu-item danger' : 'opt tree-menu-item'} disabled={opts?.disabled} onClick={() => { setMenu(undefined); run() }}>
      <Icon name={icon} size={13} />
      <span>{label}</span>
    </button>
  )
  const target = menu?.target

  return (
    <aside className="right">
      <h3>파일 디렉토리</h3>
      <div className="tree-legend">
        <span>작업</span>
        <span>파일</span>
        <span className="end">수정</span>
      </div>
      <div className={dropDir === '' ? 'tree drop' : 'tree'} onClick={(e) => { if (e.target === e.currentTarget) { setSelected(new Set()); setClearedActive(true) } }} onDragOver={(e) => dragOver(e, '')} onDrop={(e) => drop(e, '')} onDragLeave={(e) => { if (e.currentTarget === e.target) setDropDir(undefined) }} onContextMenu={(e) => hasProject && openMenu(e)}>
        {renderNodes(tree, 0, '')}
      </div>
      {menu && (
        <Popover anchor={new DOMRect(menu.x, menu.y - 4, 0, 0)} onClose={() => setMenu(undefined)} className="menu-pop tree-menu">
          {item('folderPlus', '새 폴더', () => startNew(target, true))}
          {item('filePlus', '새 파일', () => startNew(target, false))}
          <div className="menu-sep" />
          {target && item('scissors', '잘라내기', () => setClip({ rels: targetsOf(target.rel), cut: true }))}
          {target && item('copy', '복사', () => setClip({ rels: targetsOf(target.rel), cut: false }))}
          {item('paste', '붙여넣기', () => void paste(target), { disabled: !clip })}
          {target && <div className="menu-sep" />}
          {target && item('pencil', '이름 바꾸기', () => setEdit({ kind: 'rename', rel: target.rel }))}
          {target && item('trash', '삭제', () => void remove(targetsOf(target.rel)), { danger: true })}
        </Popover>
      )}
    </aside>
  )
}
