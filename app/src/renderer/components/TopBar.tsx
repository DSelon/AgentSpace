import { useRef, useState } from 'react'
import type { Account, Provider, Snapshot } from '../../shared/types'
import { useFitTopBar } from '../useFitTopBar'
import { useDialogs } from './Dialogs'
import { Icon } from './Icons'
import { ProjectMenu, splitPath } from './ProjectMenu'
import { ProviderUsage } from './ProviderUsage'

interface Props {
  snap: Snapshot
  now: number
  onOpenSettings(): void
  onOpenAccounts(): void
  /** 사용량 새로고침 중인 계정 id */
  refreshing: string[]
  onRefresh(id: string): void
}

export function TopBar({ snap, now, onOpenSettings, onOpenAccounts, refreshing, onRefresh }: Props) {
  const api = window.api
  const current = snap.currentProject
  const active = snap.accounts.find((a) => a.id === snap.activeAccountId)
  const activeCodex = snap.codexAccounts.find((a) => a.id === snap.activeCodexAccountId)
  const activeAgy = snap.antigravityAccounts.find((a) => a.id === snap.activeAntigravityAccountId)
  const actives = ([['claude', active], ['codex', activeCodex], ['antigravity', activeAgy]] as [Provider, Account | undefined][]).filter((x): x is [Provider, Account] => !!x[1])
  const allAccounts = [...snap.accounts, ...snap.codexAccounts, ...snap.antigravityAccounts]
  const spinning = allAccounts.some((a) => refreshing.includes(a.id))
  const { notify } = useDialogs()
  const [projectPop, setProjectPop] = useState<DOMRect>()
  const run = (p: Promise<unknown>): void => void p.catch((e: Error) => notify(e.message))
  if (projectPop && snap.projects.length === 0) setProjectPop(undefined) // 마지막 프로젝트를 지우면 빈 드롭다운을 남기지 않는다

  const headerRef = useRef<HTMLElement>(null)
  useFitTopBar(headerRef)

  return (
    <header className="topbar" ref={headerRef}>
      <section className="top-left">
        {snap.projects.length === 0 ? (
          <button className="primary" onClick={() => run(api.addProject())}><Icon name="plus" />프로젝트</button>
        ) : (
          <>
            <Icon name="folder" />
            <button
              className={projectPop ? 'project-btn open' : 'project-btn'}
              data-pop-trigger
              title={current}
              aria-haspopup="listbox"
              aria-expanded={projectPop !== undefined}
              onClick={(e) => {
                const rect = e.currentTarget.getBoundingClientRect()
                setProjectPop((p) => (p ? undefined : rect))
              }}
            >
              <span className="ellipsis">{current ? splitPath(current).name : ''}</span>
              <Icon name="down" size={12} className="project-caret" />
            </button>
            <button className="icon-btn" title="폴더 추가" aria-label="폴더 추가" onClick={() => run(api.addProject())}><Icon name="plus" /></button>
          </>
        )}
        <span className="top-sep" />
        <button className="icon-btn" title="설정" aria-label="설정" onClick={onOpenSettings}><Icon name="gear" size={16} /></button>
        <span className="app-version" title={`AgentSpace v${__APP_VERSION__}`}>v{__APP_VERSION__}</span>
      </section>

      <section className="top-right">
        <button className="icon-btn" title="계정" aria-label="계정" onClick={onOpenAccounts}><Icon name="user" size={16} /></button>
        {actives.map(([p, a]) => (
          <ProviderUsage key={p} provider={p} account={a} now={now} />
        ))}
        {allAccounts.length > 0 && (
          <button className="icon-btn usage-refresh" title="모든 계정 사용량 새로고침" aria-label="모든 계정 사용량 새로고침" disabled={spinning} onClick={() => allAccounts.forEach((a) => onRefresh(a.id))}>
            <Icon name="refresh" className={spinning ? 'spin' : undefined} />
          </button>
        )}
      </section>
      <ProjectMenu snap={snap} anchor={projectPop} onClose={() => setProjectPop(undefined)} />
    </header>
  )
}
