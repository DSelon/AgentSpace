import { Fragment, useRef, useState } from 'react'
import { PROVIDER_LABEL, type Account, type Provider, type Snapshot } from '../../shared/types'
import { orderStrings } from '../../core/agentOrder'
import { nearestRanks, orderedUsage } from '../../core/limits'
import { useDragReorder } from '../useDragReorder'
import { useFitTopBar } from '../useFitTopBar'
import { accountLabel, formatWhen, levelClass, usageView } from '../format'
import { useDialogs } from './Dialogs'
import { Icon, ProviderIcon } from './Icons'
import { Popover } from './Popover'
import { UsageLabel } from './UsageLabel'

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

/** 제공자 하나의 현재 계정 사용량: 요금제가 가진 구간마다(있는 것만) 게이지, 사용률, 초기화 시각. 제공자 아이콘·색으로 다른 제공자와 구분한다 */
function Usage({ provider, account, now }: { provider: Provider; account: Account; now: number }) {
  const windows = orderedUsage(account.usage)
  const labels = windows.map((w) => w.label)
  const limited = account.limitedUntil !== undefined && account.limitedUntil > now
  const views = windows.map((w) => usageView(w.window, now))
  const ranks = nearestRanks(views.map((v) => v.value))
  return (
    <div className={`usage-group ${provider}`}>
      <ProviderIcon provider={provider} size={15} tint className="usage-mark" />
      <div className="usage-main">
      {windows.map((w, i) => {
        const v = views[i]
        return (
          <div key={w.key} data-rank={ranks[i]} className={`meter${levelClass(v.value)}`} title={`${PROVIDER_LABEL[provider]} ${w.label} · ${v.updated} · 초기화 ${v.reset}`}>
            <UsageLabel label={w.label} all={labels} className="meter-label" />
            <span className="meter-bar"><i style={{ width: `${v.value ?? 0}%` }} /></span>
            <b className="meter-pct">{v.percent}</b>
            <span className="meter-reset"><Icon name="clock" size={11} /><span className="reset-time">{v.reset}</span></span>
          </div>
        )
      })}
      {limited && <span className="limit-badge" title={`${PROVIDER_LABEL[provider]} 한도 도달 · 초기화 ${formatWhen(account.limitedUntil!)}`}><Icon name="alert" size={12} /><span className="limit-text">한도 도달</span></span>}
      </div>
    </div>
  )
}

export function TopBar({ snap, now, onOpenSettings, onOpenAccounts, refreshing, onRefresh }: Props) {
  const api = window.api
  const current = snap.currentProject
  const active = snap.accounts.find((a) => a.id === snap.activeAccountId)
  const activeCodex = snap.codexAccounts.find((a) => a.id === snap.activeCodexAccountId)
  const activeAgy = snap.antigravityAccounts.find((a) => a.id === snap.activeAntigravityAccountId)
  const actives = ([['claude', active], ['codex', activeCodex], ['antigravity', activeAgy]] as [Provider, Account | undefined][]).filter((x): x is [Provider, Account] => !!x[1])
  const spinning = actives.some(([, a]) => refreshing.includes(a.id))
  const { notify, ask } = useDialogs()
  const [projectPop, setProjectPop] = useState<DOMRect>()
  const run = (p: Promise<unknown>): void => void p.catch((e: Error) => notify(e.message))
  // 드롭다운 항목의 제거 버튼: 그 프로젝트를 선택하지 않고, 드롭다운도 닫지 않는다
  const removeProject = (p: string): void => {
    void ask('프로젝트 목록에서 제거할까요? 폴더와 파일은 삭제되지 않습니다.', { title: '프로젝트 제거', confirmLabel: '제거', danger: true }).then((ok) => ok && run(api.removeProject(p)))
  }
  if (projectPop && snap.projects.length === 0) setProjectPop(undefined) // 마지막 프로젝트를 지우면 빈 드롭다운을 남기지 않는다
  // 드롭다운 항목 끌기: 제거 버튼에서 시작한 누르기는 제외(선택 버튼 위에서는 끌 수 있다)
  const drag = useDragReorder(snap.projects, (paths) => api.reorderProjects(paths), (e) => notify(e.message), '.icon-btn')
  const projectList = drag.order ? orderStrings(snap.projects, drag.order) : snap.projects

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
        {actives.length > 0 ? (
          <button className="account-btn" data-count={actives.length} title={actives.map(([p, a]) => `${PROVIDER_LABEL[p]}: ${accountLabel(a)}`).join('\n')} onClick={onOpenAccounts}>
            {actives.map(([p, a], i) => (
              <Fragment key={p}>
                {i > 0 && <span className="acct-sep">/</span>}
                <span className={`acct ${p}`}>
                  <ProviderIcon provider={p} size={14} tint />
                  <span className="ellipsis">{a.email ?? '계정'}</span>
                </span>
              </Fragment>
            ))}
          </button>
        ) : (
          <button onClick={onOpenAccounts}><Icon name="user" />계정</button>
        )}
        {actives.map(([p, a]) => (
          <Usage key={p} provider={p} account={a} now={now} />
        ))}
        {actives.length > 0 && (
          <button className="icon-btn usage-refresh" title="Claude Code·Codex·Antigravity 사용량 새로고침" aria-label="Claude Code·Codex·Antigravity 사용량 새로고침" disabled={spinning} onClick={() => actives.forEach(([, a]) => onRefresh(a.id))}>
            <Icon name="refresh" className={spinning ? 'spin' : undefined} />
          </button>
        )}
      </section>
      {projectPop && (
        <Popover anchor={projectPop} onClose={() => setProjectPop(undefined)} className="project-pop">
          {projectList.map((p) => {
            const { name, parent } = splitPath(p)
            return (
              <div
                key={p}
                ref={drag.rowRef(p)}
                className={`opt project-opt${p === current ? ' on' : ''}${p === drag.dragId ? ' dragging' : ''}`}
                onPointerDown={(e) => drag.start(e, p)}
              >
                <button
                  role="option"
                  aria-selected={p === current}
                  className="project-pick"
                  title={p}
                  onClick={() => {
                    if (drag.wasDragged()) return // 끌어서 놓은 직후의 클릭은 선택·닫기로 보지 않는다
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
                <button className="icon-btn ghost" title="프로젝트 제거" aria-label="프로젝트 제거" onClick={() => removeProject(p)}>
                  <Icon name="trash" size={13} />
                </button>
              </div>
            )
          })}
        </Popover>
      )}
    </header>
  )
}
