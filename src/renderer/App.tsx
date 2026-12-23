import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent } from 'react'
import { CENTER_MIN, EDGE_DEFAULT, EDGE_MIN, clampEdge, fitSizes, resolveLayout, type PanelEdge } from '../core/panelSizes'
import type { AgentMeta, PanelSizes, Snapshot } from '../shared/types'
import { useDialogs } from './components/Dialogs'
import { ChatPane } from './components/ChatPane'
import { AccountDialog } from './components/AccountDialog'
import { SettingsDialog } from './components/SettingsDialog'
import { FilePane } from './components/FilePane'
import { FileTree } from './components/FileTree'
import { Icon } from './components/Icons'
import { LeftPanel } from './components/LeftPanel'
import { TabBar, type Row } from './components/TabBar'
import { AvatarColorContext } from './components/Initials'
import { TopBar } from './components/TopBar'
import { subAsAgent } from './format'
import { useTheme } from './theme'
import { listSelectedId, treeActiveRel } from './treeActive'
import { removeOpenFiles } from './removeOpenFiles'

type DialogKind = 'settings' | 'accounts' | null

const FOLD_KEY = 'agentspace.foldDefault'

/** 닫은 탭 다음에 활성화할 탭: 오른쪽 이웃, 없으면 왼쪽 이웃 */
function neighborAfterClose(list: string[], closed: string): string | undefined {
  const i = list.indexOf(closed)
  const rest = list.filter((x) => x !== closed)
  return rest[Math.min(i, rest.length - 1)]
}

export default function App() {
  const [snap, setSnap] = useState<Snapshot | null>(null)
  // 탭 상태: 에이전트 줄 / 파일 줄. 아래 창에는 마지막으로 고른 줄(shownRow)의 활성 탭이 표시된다.
  const [openAgents, setOpenAgents] = useState<string[]>([])
  const [activeAgent, setActiveAgent] = useState<string>()
  const [openFiles, setOpenFiles] = useState<string[]>([])
  const [activeFile, setActiveFile] = useState<string>()
  const filesRef = useRef(openFiles)
  filesRef.current = openFiles
  const [row, setRow] = useState<Row>('chat')
  const [dirty, setDirty] = useState<Record<string, boolean>>({})
  const [dialog, setDialog] = useState<DialogKind>(null)
  const [filesVersion, setFilesVersion] = useState(0)
  const [now, setNow] = useState(Date.now())
  const [refreshing, setRefreshing] = useState<string[]>([])
  const { notify, ask } = useDialogs()
  // 코드 파일을 새로 열 때 괄호 구간을 접어 둘지. 모든 파일 탭이 같은 값을 보고, 다음 실행에도 유지한다.
  const [foldDefault, setFoldDefault] = useState(() => {
    try {
      return localStorage.getItem(FOLD_KEY) === '1'
    } catch {
      return false
    }
  })
  const toggleFold = useCallback((): void => {
    setFoldDefault((prev) => {
      try {
        localStorage.setItem(FOLD_KEY, prev ? '0' : '1')
      } catch {
        /* 저장 실패는 무시: 이번 실행에서만 적용 */
      }
      return !prev
    })
  }, [])
  const theme = useTheme(snap?.settings.theme ?? 'system')
  // 레이아웃: 자동이면 창 가로세로 비율로 가로/세로 결정. 영역 크기는 끌어서 조정(live)하고 놓으면 설정에 저장한다.
  const bodyRef = useRef<HTMLDivElement>(null)
  const [win, setWin] = useState({ w: window.innerWidth, h: window.innerHeight })
  const [bodySize, setBodySize] = useState({ w: 0, h: 0 })
  const [live, setLive] = useState<PanelSizes>({})
  useEffect(() => {
    const onResize = (): void => setWin({ w: window.innerWidth, h: window.innerHeight })
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])
  const savedSizes = JSON.stringify(snap?.settings.panelSizes ?? {})
  useEffect(() => setLive({}), [savedSizes]) // 저장값이 반영되면 드래그 중 임시 값은 버린다
  const hasBody = !!snap
  useEffect(() => {
    const el = bodyRef.current
    if (!el) return
    const ro = new ResizeObserver(() => setBodySize({ w: el.clientWidth, h: el.clientHeight }))
    ro.observe(el)
    setBodySize({ w: el.clientWidth, h: el.clientHeight })
    return () => ro.disconnect()
  }, [hasBody])

  useEffect(() => {
    void window.api.getState().then(setSnap)
    const off = window.api.onEvent((e) => {
      if (e.type === 'snapshot') setSnap(e.snapshot)
      else if (e.type === 'files') setFilesVersion((v) => v + 1)
    })
    const timer = setInterval(() => setNow(Date.now()), 30_000)
    return () => {
      off()
      clearInterval(timer)
    }
  }, [])

  const project = snap?.currentProject
  // 프로젝트가 바뀌면 열린 탭을 비우고 그 프로젝트에 저장된 탭을 복원한다. 복원이 끝나기 전에는 저장하지 않는다(빈 상태로 덮어쓰기 방지).
  const [tabsReadyFor, setTabsReadyFor] = useState<string>()
  useEffect(() => {
    setTabsReadyFor(undefined)
    setOpenAgents([])
    setActiveAgent(undefined)
    setOpenFiles([])
    setActiveFile(undefined)
    setDirty({})
    setRow('chat')
    if (!project) return
    let cancelled = false
    void window.api.getTabs(project).then((t) => {
      if (cancelled) return
      if (t) {
        setOpenAgents(t.agents)
        setActiveAgent(t.activeAgent)
        setOpenFiles(t.files)
        setActiveFile(t.activeFile)
        setRow(t.row)
      }
      setTabsReadyFor(project)
    })
    return () => {
      cancelled = true
    }
  }, [project])
  useEffect(() => {
    if (!project || tabsReadyFor !== project) return
    void window.api.setTabs(project, { agents: openAgents, activeAgent, files: openFiles, activeFile, row })
  }, [project, tabsReadyFor, openAgents, activeAgent, openFiles, activeFile, row])

  // 서브에이전트도 같은 탭으로 연다(읽기 전용). 이름·상태는 에이전트 행과 같은 모양으로 맞춘 AgentMeta로 바꿔 쓴다.
  const subs: (AgentMeta & { parent: string })[] = snap?.agents.flatMap((a) => a.subagents.map((s) => subAsAgent(s, a))) ?? []
  const subIds = new Set(subs.map((s) => s.id))
  const tabAgents: AgentMeta[] = [...(snap?.agents ?? []), ...subs]
  const parentOf = useRef(new Map<string, string>())
  parentOf.current = new Map(subs.map((s) => [s.id, s.parent]))

  // 삭제된 에이전트(와 사라진 서브에이전트)의 탭 정리. 선택 중이던 서브에이전트가 사라지면 부모를 선택한다.
  const agentIds = tabAgents.map((a) => a.id).join(',')
  const lastParents = useRef(new Map<string, string>())
  useEffect(() => {
    if (!snap) return
    const alive = new Set(tabAgents.map((a) => a.id))
    setOpenAgents((list) => (list.every((id) => alive.has(id)) ? list : list.filter((id) => alive.has(id))))
    setActiveAgent((id) => {
      if (!id || alive.has(id)) return id
      const parent = lastParents.current.get(id)
      return parent && alive.has(parent) ? parent : undefined
    })
    lastParents.current = new Map([...lastParents.current, ...parentOf.current])
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agentIds])

  const onDirtyChange = useCallback((rel: string, isDirty: boolean) => {
    setDirty((d) => {
      if (!!d[rel] === isDirty) return d
      const next = { ...d }
      if (isDirty) next[rel] = true
      else delete next[rel]
      return next
    })
  }, [])

  const pickAgent = (id: string): void => {
    setOpenAgents((l) => (l.includes(id) ? l : [...l, id]))
    setActiveAgent(id)
    setRow('chat')
  }
  const [tabPickSeq, setTabPickSeq] = useState(0) // 파일 탭을 직접 고른 횟수(디렉토리 선택 해제용)
  const pickFileTab = (rel: string): void => {
    pickFile(rel)
    setTabPickSeq((n) => n + 1)
  }
  const pickFile = (rel: string): void => {
    setOpenFiles((l) => (l.includes(rel) ? l : [...l, rel]))
    setActiveFile(rel)
    setRow('file')
  }
  const closeAgent = (id: string): void => {
    if (id === activeAgent) setActiveAgent(neighborAfterClose(openAgents, id))
    setOpenAgents((l) => l.filter((x) => x !== id))
  }
  const closeFile = (rel: string): void => {
    if (dirty[rel]) {
      void ask(`'${rel}'에 저장하지 않은 변경이 있습니다. 버리고 닫을까요?`, { title: '파일 닫기', confirmLabel: '버리고 닫기', danger: true }).then((ok) => ok && removeFile(rel))
    } else removeFile(rel)
  }
  const removeFile = (rel: string): void => {
    if (rel === activeFile) setActiveFile(neighborAfterClose(openFiles, rel))
    setOpenFiles((l) => l.filter((x) => x !== rel))
    setDirty((d) => {
      if (!d[rel]) return d
      const next = { ...d }
      delete next[rel]
      return next
    })
  }

  // 파일 디렉토리에서 이름이 바뀌거나 옮겨지거나 지워진 경로(폴더면 그 아래 전체)를 열린 파일 탭에 반영한다.
  const underPath = (r: string, rel: string): boolean => r === rel || r.startsWith(rel + '/')
  const hasDirtyUnder = (rel: string): boolean => Object.keys(dirty).some((r) => underPath(r, rel))
  const onMoved = (from: string, to: string): void => {
    const map = (r: string): string => (underPath(r, from) ? to + r.slice(from.length) : r)
    filesRef.current = filesRef.current.map(map)
    setOpenFiles((l) => l.map(map))
    setActiveFile((a) => a && map(a))
  }
  const onRemoved = (rel: string): void => {
    // 연속 호출(다중 삭제)에서도 앞선 결과 위에서 계산하도록 ref의 최신 목록을 쓴다
    const prev = filesRef.current
    const { rest } = removeOpenFiles(prev, undefined, rel)
    filesRef.current = rest
    setActiveFile((a) => (a && underPath(a, rel) ? removeOpenFiles(prev, a, rel).active : a))
    setOpenFiles(rest)
    setDirty((d) => Object.fromEntries(Object.entries(d).filter(([r]) => !underPath(r, rel))))
  }

  const refreshAccount = (id: string): void => {
    setRefreshing((l) => (l.includes(id) ? l : [...l, id]))
    void window.api
      .refreshAccount(id)
      .catch((e: Error) => notify(e.message))
      .finally(() => setRefreshing((l) => l.filter((x) => x !== id)))
  }

  const avatarColors = useMemo(() => new Map((snap?.agents ?? []).map((a) => [a.name, { fg: a.avatarFg, bg: a.avatarBg, provider: a.provider }])), [snap?.agents])
  if (!snap) return <div className="loading">…</div>

  const layout = resolveLayout(snap.settings.layout, win.w, win.h)
  const horizontal = layout === 'horizontal'
  const [e0, e1]: [PanelEdge, PanelEdge] = horizontal ? ['left', 'right'] : ['top', 'bottom']
  const want = (e: PanelEdge): number => live[e] ?? snap.settings.panelSizes[e] ?? EDGE_DEFAULT[e]
  const total = horizontal ? bodySize.w : bodySize.h
  const [size0, size1] = total > 0 ? fitSizes(total, [want(e0), want(e1)], [EDGE_MIN[e0], EDGE_MIN[e1]], CENTER_MIN[layout]) : [want(e0), want(e1)]
  const sizes: Record<PanelEdge, number> = { left: 0, right: 0, top: 0, bottom: 0, [e0]: size0, [e1]: size1 }
  const bodyStyle = horizontal ? { gridTemplateColumns: `${size0}px minmax(0, 1fr) ${size1}px` } : { gridTemplateRows: `${size0}px minmax(0, 1fr) ${size1}px` }

  const commitSize = (edge: PanelEdge, value: number | undefined): void => {
    const next = { ...snap.settings.panelSizes, [edge]: value }
    setLive((l) => ({ ...l, [edge]: value ?? EDGE_DEFAULT[edge] }))
    void window.api.setSettings({ panelSizes: next })
  }
  // 포인터 캡처에 기대지 않고 window에서 이동/종료를 받는다(창 밖으로 나가도, 캡처가 풀려도 끝까지 따라간다).
  const startResize = (e: PointerEvent<HTMLElement>, edge: PanelEdge): void => {
    if (e.button !== 0) return
    e.preventDefault() // 드래그 중 텍스트 선택 방지
    const start = horizontal ? e.clientX : e.clientY
    const startSize = sizes[edge]
    const other = sizes[edge === e0 ? e1 : e0]
    const sign = edge === 'left' || edge === 'top' ? 1 : -1
    const compute = (ev: globalThis.PointerEvent): number =>
      clampEdge(edge, startSize + sign * ((horizontal ? ev.clientX : ev.clientY) - start), total, other, CENTER_MIN[layout])
    let moved = false
    document.body.classList.add(horizontal ? 'resizing-col' : 'resizing-row')
    const move = (ev: globalThis.PointerEvent): void => {
      moved = true
      setLive((l) => ({ ...l, [edge]: compute(ev) }))
    }
    const up = (ev: globalThis.PointerEvent): void => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', up)
      document.body.classList.remove('resizing-col', 'resizing-row')
      if (moved) commitSize(edge, compute(ev)) // 끌지 않은 클릭은 저장하지 않는다(창이 좁아 줄어든 크기가 저장되는 것 방지)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', up)
  }
  const resizer = (edge: PanelEdge) => {
    // 위아래 배치에서는 핸들(6px)을 패널 안쪽에 둬 가운데 영역(편집기)의 스크롤바를 덮지 않는다.
    const inset = horizontal ? 3 : 6
    const pos = edge === 'left' || edge === 'top' ? { [horizontal ? 'left' : 'top']: sizes[edge] - inset } : { [horizontal ? 'right' : 'bottom']: sizes[edge] - inset }
    return <div className={`resizer ${horizontal ? 'col' : 'row'}`} style={pos} onPointerDown={(e) => startResize(e, edge)} onDoubleClick={() => commitSize(edge, undefined)} title="끌어서 크기 조정 · 더블클릭: 기본 크기" />
  }

  // 선택한 줄에 활성 탭이 없으면(모두 닫힘) 다른 줄을 보여준다.
  const shown: Row | undefined =
    row === 'chat' ? (activeAgent ? 'chat' : activeFile ? 'file' : undefined) : activeFile ? 'file' : activeAgent ? 'chat' : undefined
  const dark = theme === 'dark'

  return (
    <AvatarColorContext.Provider value={avatarColors}>
    <div className="app">
      <TopBar snap={snap} now={now} refreshing={refreshing} onRefresh={refreshAccount} onOpenSettings={() => setDialog('settings')} onOpenAccounts={() => setDialog('accounts')} />
      <div ref={bodyRef} className={`body ${layout}`} style={bodyStyle}>
        <LeftPanel snap={snap} selectedId={listSelectedId(shown, activeAgent)} onSelect={pickAgent} />
        <main className="center">
          <TabBar
            agents={tabAgents}
            openAgents={openAgents}
            activeAgent={activeAgent}
            openFiles={openFiles}
            activeFile={activeFile}
            shown={shown}
            dirty={dirty}
            onPickAgent={pickAgent}
            onCloseAgent={closeAgent}
            onPickFile={pickFileTab}
            onCloseFile={closeFile}
            onReorderAgents={setOpenAgents}
            onReorderFiles={setOpenFiles}
          />
          <div className="pane">
            {/* 열린 탭은 모두 마운트해 두고 보이는 것만 켠다(스크롤 위치, 편집 중인 내용 유지) */}
            {openAgents.map((id) => {
              const a = tabAgents.find((x) => x.id === id)
              return a && <div key={id} className={shown === 'chat' && id === activeAgent ? 'layer' : 'layer off'}><ChatPane agent={a} readOnly={subIds.has(id)} dark={dark} /></div>
            })}
            {openFiles.map((rel) => (
              <div key={`${project}:${rel}`} className={shown === 'file' && rel === activeFile ? 'layer' : 'layer off'}>
                <FilePane rel={rel} version={filesVersion} dark={dark} onDirtyChange={onDirtyChange} foldDefault={foldDefault} onToggleFold={toggleFold} onOpenFile={pickFile} />
              </div>
            ))}
            {!shown && <div className="empty"><Icon name="chat" size={30} /></div>}
          </div>
        </main>
        <FileTree
          key={project ?? 'none'}
          agents={snap.agents}
          marks={snap.marks}
          version={filesVersion}
          now={now}
          activeRel={treeActiveRel(shown, activeFile)}
          showSelection={shown !== 'chat'}
          tabPickSeq={tabPickSeq}
          hasProject={!!project}
          onOpen={pickFile}
          hasDirtyUnder={hasDirtyUnder}
          onMoved={onMoved}
          onRemoved={onRemoved}
        />
        {resizer(e0)}
        {resizer(e1)}
      </div>
      {dialog === 'settings' && <SettingsDialog settings={snap.settings} onClose={() => setDialog(null)} />}
      {dialog === 'accounts' && <AccountDialog snap={snap} now={now} refreshing={refreshing} onRefresh={refreshAccount} onClose={() => setDialog(null)} />}
    </div>
    </AvatarColorContext.Provider>
  )
}
