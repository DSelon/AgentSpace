import { useState } from 'react'
import type { Account, Snapshot, UsageWindowKey } from '../../shared/types'
import { accountLabel, formatWhen, usageView } from '../format'
import { useDialogs } from './Dialogs'
import { Icon } from './Icons'
import { Popover } from './Popover'

interface Props {
  snap: Snapshot
  now: number
  onOpenSettings(): void
  onOpenAccounts(): void
  /** 사용량 새로고침 중인 계정 id */
  refreshing: string[]
  onRefresh(id: string): void
}

/** 경로의 마지막 폴더 이름과 그 위 경로 */
function splitPath(p: string): { name: string; parent: string } {
  const parts = p.split(/[\\/]/).filter(Boolean)
  const name = parts.pop() ?? p
  return { name, parent: parts.join('\\') }
}

const WINDOWS: { key: UsageWindowKey; label: string }[] = [
  { key: 'five_hour', label: '5시간' },
  { key: 'seven_day', label: '주간' }
]

function levelClass(value: number | undefined): string {
  if (value === undefined) return ''
  return value >= 90 ? ' high' : value >= 70 ? ' mid' : ''
}

/** 현재 계정의 사용량: 5시간/주간 각각 게이지, 사용률, 초기화 시각 */
function Usage({ account, now }: { account: Account; now: number }) {
  const limited = account.limitedUntil !== undefined && account.limitedUntil > now
  return (
    <div className="usage-main">
      {WINDOWS.map((w) => {
        const v = usageView(account.usage?.[w.key], now)
        return (
          <div key={w.key} className={`meter${levelClass(v.value)}`} title={`${w.label} · ${v.updated}`}>
            <span className="meter-label">{w.label}</span>
            <span className="meter-bar"><i style={{ width: `${v.value ?? 0}%` }} /></span>
            <b className="meter-pct">{v.percent}</b>
            <span className="meter-reset"><Icon name="clock" size={11} /><span className={v.reset === '--' ? 'reset-time none' : 'reset-time'}>{v.reset}</span></span>
          </div>
        )
      })}
      {limited && <span className="limit-badge" title={`초기화 ${formatWhen(account.limitedUntil!)}`}>한도 도달</span>}
    </div>
  )
}

export function TopBar({ snap, now, onOpenSettings, onOpenAccounts, refreshing, onRefresh }: Props) {
  const api = window.api
  const current = snap.currentProject
  const active = snap.accounts.find((a) => a.id === snap.activeAccountId)
  const { notify, ask } = useDialogs()
  const [projectPop, setProjectPop] = useState<DOMRect>()
  const run = (p: Promise<unknown>): void => void p.catch((e: Error) => notify(e.message))
  const removeProject = (): void => {
    if (!current) return
    void ask('프로젝트 목록에서 제거할까요? 폴더와 파일은 삭제되지 않습니다.', { title: '프로젝트 제거', confirmLabel: '제거', danger: true }).then((ok) => ok && run(api.removeProject(current)))
  }

  return (
    <header className="topbar">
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
            <button
              className="icon-btn"
              title="목록에서 제거"
              aria-label="목록에서 제거"
              disabled={!current}
              onClick={removeProject}
            >
              <Icon name="close" />
            </button>
          </>
        )}
        <span className="top-sep" />
        <button className="icon-btn" title="설정" aria-label="설정" onClick={onOpenSettings}><Icon name="gear" size={16} /></button>
      </section>

      <section className="top-right">
        {active ? (
          <button className="account-btn" title={accountLabel(active)} onClick={onOpenAccounts}>
            <Icon name="user" />
            <span className="ellipsis">{active.email ?? '계정'}</span>
          </button>
        ) : (
          <button onClick={onOpenAccounts}><Icon name="user" />계정</button>
        )}
        {active && <Usage account={active} now={now} />}
        {active && (
          <button className="icon-btn usage-refresh" title="사용량 새로고침" aria-label="사용량 새로고침" disabled={refreshing.includes(active.id)} onClick={() => onRefresh(active.id)}>
            <Icon name="refresh" className={refreshing.includes(active.id) ? 'spin' : undefined} />
          </button>
        )}
      </section>
      {projectPop && (
        <Popover anchor={projectPop} onClose={() => setProjectPop(undefined)} className="project-pop">
          {snap.projects.map((p) => {
            const { name, parent } = splitPath(p)
            return (
              <button
                key={p}
                role="option"
                aria-selected={p === current}
                className={p === current ? 'opt project-opt on' : 'opt project-opt'}
                title={p}
                onClick={() => {
                  setProjectPop(undefined)
                  if (p !== current) run(api.selectProject(p))
                }}
              >
                <Icon name="folder" size={14} />
                <span className="project-text">
                  <b className="ellipsis">{name}</b>
                  <span className="ellipsis">{parent}</span>
                </span>
                {p === current && <Icon name="check" size={13} />}
              </button>
            )
          })}
        </Popover>
      )}
    </header>
  )
}
