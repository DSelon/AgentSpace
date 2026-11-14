import { useEffect, useState } from 'react'
import type { Snapshot } from '../shared/types'
import { AccountDialog, SettingsDialog } from './components/Dialogs'
import { ChatPane } from './components/ChatPane'
import { FilePane } from './components/FilePane'
import { FileTree } from './components/FileTree'
import { Icon } from './components/Icons'
import { LeftPanel } from './components/LeftPanel'
import { TopBar } from './components/TopBar'

type Tab = 'chat' | 'file'
type DialogKind = 'settings' | 'accounts' | null

export default function App() {
  const [snap, setSnap] = useState<Snapshot | null>(null)
  const [agentId, setAgentId] = useState<string>()
  const [tab, setTab] = useState<Tab>('chat')
  const [openFile, setOpenFile] = useState<string>()
  const [dialog, setDialog] = useState<DialogKind>(null)
  const [filesVersion, setFilesVersion] = useState(0)
  const [now, setNow] = useState(Date.now())
  const [fileDirty, setFileDirty] = useState(false)

  // 저장하지 않은 파일 편집이 있으면 이동 전에 확인한다.
  const confirmLeave = (): boolean => !fileDirty || confirm('저장하지 않은 변경이 있습니다. 버리고 이동할까요?')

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
  // 프로젝트가 바뀌면 선택/열린 파일 초기화
  useEffect(() => {
    setAgentId(undefined)
    setOpenFile(undefined)
    setTab('chat')
  }, [project])

  if (!snap) return <div className="loading">불러오는 중…</div>

  const agent = snap.agents.find((a) => a.id === agentId)

  return (
    <div className="app">
      <TopBar snap={snap} now={now} onOpenSettings={() => setDialog('settings')} onOpenAccounts={() => setDialog('accounts')} />
      <div className="body">
        <LeftPanel snap={snap} selectedId={agentId} onSelect={(id) => { if (!confirmLeave()) return; setAgentId(id); setTab('chat') }} />
        <main className="center">
          <div className="tabs">
            <button className={tab === 'chat' ? 'tab active' : 'tab'} onClick={() => confirmLeave() && setTab('chat')}>
              <Icon name="chat" />에이전트 대화
            </button>
            <button className={tab === 'file' ? 'tab active' : 'tab'} onClick={() => setTab('file')}>
              <Icon name="file" />파일{openFile ? ` · ${openFile}` : ''}
            </button>
          </div>
          <div className="pane">
            {tab === 'chat' ? (
              agent ? <ChatPane key={agent.id} agent={agent} /> : <div className="empty">{project ? '왼쪽에서 에이전트를 선택하거나 새로 만드세요.' : '상단에서 프로젝트 폴더를 추가하세요.'}</div>
            ) : openFile ? (
              <FilePane key={`${project}:${openFile}`} rel={openFile} version={filesVersion} onDirtyChange={setFileDirty} />
            ) : (
              <div className="empty">오른쪽 파일 디렉토리에서 파일을 선택하세요.</div>
            )}
          </div>
        </main>
        <FileTree
          key={project ?? 'none'}
          marks={snap.marks}
          version={filesVersion}
          now={now}
          activeRel={openFile}
          hasProject={!!project}
          onOpen={(rel) => { if (rel !== openFile && !confirmLeave()) return; setOpenFile(rel); setTab('file') }}
        />
      </div>
      {dialog === 'settings' && <SettingsDialog settings={snap.settings} onClose={() => setDialog(null)} />}
      {dialog === 'accounts' && <AccountDialog snap={snap} onClose={() => setDialog(null)} />}
    </div>
  )
}
