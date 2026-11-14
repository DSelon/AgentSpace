import type { Snapshot } from '../../shared/types'
import { usageText } from '../format'
import { Icon } from './Icons'

interface Props {
  snap: Snapshot
  now: number
  onOpenSettings(): void
  onOpenAccounts(): void
}

export function TopBar({ snap, now, onOpenSettings, onOpenAccounts }: Props) {
  const api = window.api
  const current = snap.currentProject
  const run = (p: Promise<unknown>): void => void p.catch((e: Error) => alert(e.message))

  return (
    <header className="topbar">
      <section className="top-group">
        <Icon name="folder" />
        <span className="label">프로젝트</span>
        <select value={current ?? ''} onChange={(e) => run(api.selectProject(e.target.value))} disabled={snap.projects.length === 0}>
          {snap.projects.length === 0 && <option value="">(없음)</option>}
          {snap.projects.map((p) => (
            <option key={p} value={p}>{p}</option>
          ))}
        </select>
        <button className="icon-btn" title="폴더 추가" onClick={() => run(api.addProject())}><Icon name="plus" /></button>
        <button
          className="icon-btn"
          title="목록에서 제거"
          disabled={!current}
          onClick={() => current && confirm('프로젝트 목록에서 제거할까요? (폴더와 파일은 삭제되지 않습니다)') && run(api.removeProject(current))}
        >
          <Icon name="close" />
        </button>
      </section>
      <span className="divider" />
      <section className="top-group">
        <button onClick={onOpenSettings}><Icon name="gear" />설정</button>
      </section>
      <span className="divider" />
      <section className="top-group">
        <Icon name="user" />
        <span className="label">계정</span>
        <select value={snap.activeAccountId ?? ''} onChange={(e) => run(api.switchAccount(e.target.value))} disabled={snap.accounts.length === 0}>
          {snap.accounts.length === 0 && <option value="">(없음)</option>}
          {snap.accounts.map((a) => (
            <option key={a.id} value={a.id}>{a.name}</option>
          ))}
        </select>
        <button onClick={onOpenAccounts}>계정 관리</button>
      </section>
      <span className="divider" />
      <section className="top-group usage">
        <span className="label">사용량</span>
        {snap.accounts.length === 0 && <span className="muted">계정 없음</span>}
        {snap.accounts.map((a) => (
          <span key={a.id} className={a.id === snap.activeAccountId ? 'chip active' : 'chip'} title={a.email ?? ''}>
            <b>{a.name}</b> {usageText(a, now)}
          </span>
        ))}
      </section>
    </header>
  )
}
