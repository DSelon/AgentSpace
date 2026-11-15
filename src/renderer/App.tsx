import { useCallback, useEffect, useState } from 'react'
import type { Snapshot } from '../shared/types'
import { AccountDialog, SettingsDialog } from './components/Dialogs'
import { ChatPane } from './components/ChatPane'
import { FilePane } from './components/FilePane'
import { FileTree } from './components/FileTree'
import { Icon } from './components/Icons'
import { LeftPanel } from './components/LeftPanel'
import { TabBar, type Row } from './components/TabBar'
import { TopBar } from './components/TopBar'
import { useTheme } from './theme'

type DialogKind = 'settings' | 'accounts' | null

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
  const [row, setRow] = useState<Row>('chat')
  const [dirty, setDirty] = useState<Record<string, boolean>>({})
  const [dialog, setDialog] = useState<DialogKind>(null)
  const [filesVersion, setFilesVersion] = useState(0)
  const [now, setNow] = useState(Date.now())
  const theme = useTheme(snap?.settings.theme ?? 'system')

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
  // 프로젝트가 바뀌면 열린 탭 초기화
  useEffect(() => {
    setOpenAgents([])
    setActiveAgent(undefined)
    setOpenFiles([])
    setActiveFile(undefined)
    setDirty({})
    setRow('chat')
  }, [project])

  // 삭제된 에이전트의 탭 정리
  const agentIds = snap?.agents.map((a) => a.id).join(',')
  useEffect(() => {
    if (!snap) return
    const alive = new Set(snap.agents.map((a) => a.id))
    setOpenAgents((list) => (list.every((id) => alive.has(id)) ? list : list.filter((id) => alive.has(id))))
    setActiveAgent((id) => (id && !alive.has(id) ? undefined : id))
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
    if (dirty[rel] && !confirm(`'${rel}'에 저장하지 않은 변경이 있습니다. 버리고 닫을까요?`)) return
    if (rel === activeFile) setActiveFile(neighborAfterClose(openFiles, rel))
    setOpenFiles((l) => l.filter((x) => x !== rel))
    setDirty((d) => {
      if (!d[rel]) return d
      const next = { ...d }
      delete next[rel]
      return next
    })
  }

  if (!snap) return <div className="loading">…</div>

  // 선택한 줄에 활성 탭이 없으면(모두 닫힘) 다른 줄을 보여준다.
  const shown: Row | undefined =
    row === 'chat' ? (activeAgent ? 'chat' : activeFile ? 'file' : undefined) : activeFile ? 'file' : activeAgent ? 'chat' : undefined
  const dark = theme === 'dark'

  return (
    <div className="app">
      <TopBar snap={snap} now={now} onOpenSettings={() => setDialog('settings')} onOpenAccounts={() => setDialog('accounts')} />
      <div className={`body ${snap.settings.layout}`}>
        <LeftPanel snap={snap} selectedId={activeAgent} onSelect={pickAgent} />
        <main className="center">
          <TabBar
            agents={snap.agents}
            openAgents={openAgents}
            activeAgent={activeAgent}
            openFiles={openFiles}
            activeFile={activeFile}
            shown={shown}
            dirty={dirty}
            onPickAgent={pickAgent}
            onCloseAgent={closeAgent}
            onPickFile={pickFile}
            onCloseFile={closeFile}
          />
          <div className="pane">
            {/* 열린 탭은 모두 마운트해 두고 보이는 것만 켠다(스크롤 위치, 편집 중인 내용 유지) */}
            {openAgents.map((id) => {
              const a = snap.agents.find((x) => x.id === id)
              return a && <div key={id} className={shown === 'chat' && id === activeAgent ? 'layer' : 'layer off'}><ChatPane agent={a} /></div>
            })}
            {openFiles.map((rel) => (
              <div key={`${project}:${rel}`} className={shown === 'file' && rel === activeFile ? 'layer' : 'layer off'}>
                <FilePane rel={rel} version={filesVersion} dark={dark} onDirtyChange={onDirtyChange} />
              </div>
            ))}
            {!shown && <div className="empty"><Icon name={project ? 'chat' : 'folder'} size={30} /></div>}
          </div>
        </main>
        <FileTree
          key={project ?? 'none'}
          marks={snap.marks}
          version={filesVersion}
          now={now}
          activeRel={activeFile}
          hasProject={!!project}
          onOpen={pickFile}
        />
      </div>
      {dialog === 'settings' && <SettingsDialog settings={snap.settings} onClose={() => setDialog(null)} />}
      {dialog === 'accounts' && <AccountDialog snap={snap} now={now} onClose={() => setDialog(null)} />}
    </div>
  )
}
