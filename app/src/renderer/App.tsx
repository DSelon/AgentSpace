import { useEffect, useState } from 'react'
import type { Snapshot } from '../shared/types'
import { useDialogs } from './components/Dialogs'
import { ChatPane } from './components/ChatPane'
import { AccountDialog } from './components/AccountDialog'
import { SettingsDialog } from './components/SettingsDialog'
import { FilePane } from './components/FilePane'
import { FileTree } from './components/FileTree'
import { Icon } from './components/Icons'
import { LeftPanel } from './components/LeftPanel'
import { TabBar } from './components/TabBar'
import { AvatarColorContext } from './components/Initials'
import { TopBar } from './components/TopBar'
import { useTheme } from './theme'
import { listSelectedId, treeActiveRel } from './treeActive'
import { useFoldDefault } from './useFoldDefault'
import { useOpenTabs } from './useOpenTabs'
import { usePanelLayout } from './usePanelLayout'

type DialogKind = 'settings' | 'accounts' | null

export default function App() {
  const [snap, setSnap] = useState<Snapshot | null>(null)
  const [dialog, setDialog] = useState<DialogKind>(null)
  const [filesVersion, setFilesVersion] = useState(0)
  const [now, setNow] = useState(Date.now())
  const [refreshing, setRefreshing] = useState<string[]>([])
  const { notify } = useDialogs()
  const [foldDefault, toggleFold] = useFoldDefault()
  const theme = useTheme(snap?.settings.theme ?? 'system')
  const panels = usePanelLayout(snap)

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

  const tabs = useOpenTabs(snap)
  const { shown, activeAgent, activeFile } = tabs

  const refreshAccount = (id: string): void => {
    setRefreshing((l) => (l.includes(id) ? l : [...l, id]))
    void window.api
      .refreshAccount(id)
      .catch((e: Error) => notify(e.message))
      .finally(() => setRefreshing((l) => l.filter((x) => x !== id)))
  }

  if (!snap || !panels) return <div className="loading">…</div>

  const project = snap.currentProject
  const dark = theme === 'dark'

  return (
    <AvatarColorContext.Provider value={snap.agents}>
    <div className="app">
      <TopBar snap={snap} now={now} refreshing={refreshing} onRefresh={refreshAccount} onOpenSettings={() => setDialog('settings')} onOpenAccounts={() => setDialog('accounts')} />
      <div ref={panels.bodyRef} className={`body ${panels.layout}`} style={panels.bodyStyle}>
        <LeftPanel snap={snap} selectedId={listSelectedId(shown, activeAgent)} onSelect={tabs.pickAgent} />
        <main className="center">
          <TabBar
            agents={tabs.tabAgents}
            openAgents={tabs.openAgents}
            activeAgent={activeAgent}
            openFiles={tabs.openFiles}
            activeFile={activeFile}
            shown={shown}
            dirty={tabs.dirty}
            onPickAgent={tabs.pickAgent}
            onCloseAgent={tabs.closeAgent}
            onPickFile={tabs.pickFileTab}
            onCloseFile={tabs.closeFile}
            onReorderAgents={tabs.reorderAgents}
            onReorderFiles={tabs.reorderFiles}
          />
          <div className="pane">
            {/* 열린 탭은 모두 마운트해 두고 보이는 것만 켠다(스크롤 위치, 편집 중인 내용 유지) */}
            {tabs.openAgents.map((id) => {
              const a = tabs.tabAgents.find((x) => x.id === id)
              return a && <div key={id} className={shown === 'chat' && id === activeAgent ? 'layer' : 'layer off'}><ChatPane agent={a} readOnly={tabs.subIds.has(id)} dark={dark} /></div>
            })}
            {tabs.openFiles.map((rel) => (
              <div key={`${project}:${rel}`} className={shown === 'file' && rel === activeFile ? 'layer' : 'layer off'}>
                <FilePane rel={rel} version={filesVersion} dark={dark} onDirtyChange={tabs.onDirtyChange} foldDefault={foldDefault} onToggleFold={toggleFold} onOpenFile={tabs.pickFile} />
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
          tabPickSeq={tabs.tabPickSeq}
          hasProject={!!project}
          onOpen={tabs.pickFile}
          hasDirtyUnder={tabs.hasDirtyUnder}
          onMoved={tabs.onMoved}
          onRemoved={tabs.onRemoved}
        />
        {panels.resizers}
      </div>
      {dialog === 'settings' && <SettingsDialog settings={snap.settings} onClose={() => setDialog(null)} />}
      {dialog === 'accounts' && <AccountDialog snap={snap} now={now} refreshing={refreshing} onRefresh={refreshAccount} onClose={() => setDialog(null)} />}
    </div>
    </AvatarColorContext.Provider>
  )
}
