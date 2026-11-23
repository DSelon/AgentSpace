import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react'
import type { Actor, AgentMeta, FileMark, FileNode } from '../../shared/types'
import { actorKey, actorLabel, EXTERNAL_ACTOR } from '../../core/actor'
import { promptSender } from '../../core/promptSender'
import { formatAgo, formatWhen } from '../format'
import { lastMarkRows } from '../treeMarks'
import { useDialogs } from './Dialogs'
import { Icon, type IconName } from './Icons'
import { Initials } from './Initials'
import { Popover } from './Popover'
import { Tip, type TipLine } from './Tooltip'

interface Props {
  agents: AgentMeta[]
  marks: Record<string, FileMark>
  version: number
  now: number
  activeRel: string | undefined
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
  rel: string
  cut: boolean
}

const parentOf = (rel: string): string => (rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '')
const underPath = (r: string, rel: string): boolean => r === rel || r.startsWith(rel + '/')
/** IPC 오류 앞에 붙는 'Error invoking remote method ...' 접두를 뗀다 */
const errText = (e: unknown): string => (e as Error).message.replace(/^Error invoking remote method '[^']*': (Error: )?/, '')
const DIRTY_MSG = '저장하지 않은 변경이 있는 파일이 열려 있습니다. 저장한 뒤 다시 시도하세요.'

/** 트리 안에서 이름을 입력하는 칸. Enter 확정, Esc·바깥 클릭 취소 */
function NameInput({ initial, isDir, onSubmit, onCancel }: { initial: string; isDir: boolean; onSubmit(name: string): void; onCancel(): void }) {
  const ref = useRef<HTMLInputElement>(null)
  const done = useRef(false)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    el.focus()
    const dot = isDir ? -1 : initial.lastIndexOf('.')
    el.setSelectionRange(0, dot > 0 ? dot : initial.length)
  }, [initial, isDir])
  const finish = (fn: () => void): void => {
    if (done.current) return
    done.current = true
    fn()
  }
  return (
    <input
      ref={ref}
      className="tree-input"
      defaultValue={initial}
      spellCheck={false}
      onClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.key === 'Enter') finish(() => onSubmit(e.currentTarget.value))
        else if (e.key === 'Escape') finish(onCancel)
      }}
      onBlur={() => finish(onCancel)}
    />
  )
}

export function FileTree({ agents, marks, version, now, activeRel, hasProject, onOpen, hasDirtyUnder, onMoved, onRemoved }: Props) {
  const [tree, setTree] = useState<FileNode[]>([])
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [menu, setMenu] = useState<Menu>()
  const [edit, setEdit] = useState<Edit>()
  const [clip, setClip] = useState<Clip>()
  const { notify, ask } = useDialogs()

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
      setClip((c) => (c && underPath(c.rel, node.rel) ? undefined : c))
      onMoved(node.rel, to)
    })
  }
  const paste = (target?: FileNode): Promise<void> => {
    if (!clip) return Promise.resolve()
    const { rel, cut } = clip
    const dir = destDir(target)
    return attempt(async () => {
      if (cut && hasDirtyUnder(rel)) throw new Error(DIRTY_MSG)
      if (dir) expand(dir)
      const to = await window.api.pasteEntry(rel, dir, cut)
      if (cut) {
        setClip(undefined)
        if (to !== rel) onMoved(rel, to)
      }
    })
  }
  const remove = async (node: FileNode): Promise<void> => {
    const extra = [node.isDir ? '폴더 안의 모든 항목이 함께 삭제됩니다.' : '', hasDirtyUnder(node.rel) ? '저장하지 않은 변경도 사라집니다.' : ''].filter(Boolean).join(' ')
    const ok = await ask(`'${node.name}'을(를) 삭제할까요?${extra ? `\n${extra}` : ''}`, { title: '삭제', confirmLabel: '삭제', danger: true })
    if (!ok) return
    await attempt(async () => {
      try {
        await window.api.deleteEntry(node.rel)
      } catch (e) {
        const again = await ask(`휴지통으로 보낼 수 없습니다.\n${errText(e)}\n영구 삭제하면 되돌릴 수 없습니다. 영구 삭제할까요?`, { title: '영구 삭제', confirmLabel: '영구 삭제', danger: true })
        if (!again) return
        await window.api.deleteEntry(node.rel, true)
      }
      setClip((c) => (c && underPath(c.rel, node.rel) ? undefined : c))
      onRemoved(node.rel)
    })
  }

  // ---------- 표시 ----------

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
    const ctx = menu?.target?.rel === n.rel ? ' ctx' : ''
    if (n.isDir) {
      const open = expanded.has(n.rel)
      const dirWork = renderWork(n.rel, [])
      return (
        <div key={n.rel}>
          <div className={`tree-row dir${ctx}${stripe()}`} style={indent} onClick={() => toggle(n.rel)} onContextMenu={(e) => openMenu(e, n)}>
            <Tip className="tree-left" lines={dirWork.tip}>{dirWork.avatars}</Tip>
            <span className="tree-name">
              <span className={open ? 'caret open' : 'caret'}><Icon name="chevron" size={11} /></span>
              <Icon name="folder" size={13} />
              {nameCell(n)}
            </span>
            <span className="tree-right" />
          </div>
          {open && renderNodes(n.children ?? [], depth + 1, n.rel)}
        </div>
      )
    }
    const mark = marks[n.rel]
    const fileWork = renderWork(n.rel, mark?.workers ?? [])
    const hasLast = mark?.lastBy !== undefined && mark.lastAt !== undefined
    return (
      <div key={n.rel} className={`${n.rel === activeRel ? 'tree-row active' : 'tree-row'}${ctx}${stripe()}`} style={indent} onClick={() => onOpen(n.rel)} onContextMenu={(e) => openMenu(e, n)} title={n.rel}>
        <Tip className="tree-left" lines={fileWork.tip}>{fileWork.avatars}</Tip>
        <span className="tree-name">
          <Icon name="file" size={13} />
          {nameCell(n)}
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
      <div className="tree" onContextMenu={(e) => hasProject && openMenu(e)}>
        {renderNodes(tree, 0, '')}
      </div>
      {menu && (
        <Popover anchor={new DOMRect(menu.x, menu.y - 4, 0, 0)} onClose={() => setMenu(undefined)} className="menu-pop tree-menu">
          {item('folderPlus', '새 폴더', () => startNew(target, true))}
          {item('filePlus', '새 파일', () => startNew(target, false))}
          <div className="menu-sep" />
          {target && item('scissors', '잘라내기', () => setClip({ rel: target.rel, cut: true }))}
          {target && item('copy', '복사', () => setClip({ rel: target.rel, cut: false }))}
          {item('paste', '붙여넣기', () => void paste(target), { disabled: !clip })}
          {target && <div className="menu-sep" />}
          {target && item('pencil', '이름 바꾸기', () => setEdit({ kind: 'rename', rel: target.rel }))}
          {target && item('trash', '삭제', () => void remove(target), { danger: true })}
        </Popover>
      )}
    </aside>
  )
}
