import type { Account, Snapshot, UsageWindowKey } from '../../shared/types'
import { accountLabel, formatWhen, usageView } from '../format'
import { Icon } from './Icons'

interface Props {
  snap: Snapshot
  now: number
  onOpenSettings(): void
  onOpenAccounts(): void
}

const WINDOWS: { key: UsageWindowKey; label: string; short: string }[] = [
  { key: 'five_hour', label: '5시간', short: '5h' },
  { key: 'seven_day', label: '주간', short: '주' }
]

function levelClass(value: number | undefined): string {
  if (value === undefined) return ''
  return value >= 90 ? ' high' : value >= 70 ? ' mid' : ''
}

/** 현재 계정의 사용량: 5시간/주간 각각 사용률과 초기화 시각을 크게 */
function MainUsage({ account, now }: { account: Account; now: number }) {
  const limited = account.limitedUntil !== undefined && account.limitedUntil > now
  return (
    <div className="usage-main">
      {WINDOWS.map((w) => {
        const v = usageView(account.usage?.[w.key], now)
        return (
          <div key={w.key} className={`meter${levelClass(v.value)}`} title={`${accountLabel(account)} · ${w.label} · ${v.updated}`}>
            <span className="meter-label">{w.label}</span>
            <span className="meter-pct">{v.percent}</span>
            <span className="meter-bar"><i style={{ width: `${v.value ?? 0}%` }} /></span>
            <span className="meter-reset"><Icon name="refresh" size={11} />{v.reset}</span>
          </div>
        )
      })}
      {limited && (
        <span className="limit-badge" title={`초기화 ${formatWhen(account.limitedUntil!)}`}>한도 도달</span>
      )}
    </div>
  )
}

/** 나머지 계정의 사용량: 한 줄 요약 */
function OtherUsage({ account, now }: { account: Account; now: number }) {
  const tip = WINDOWS.map((w) => {
    const v = usageView(account.usage?.[w.key], now)
    return `${w.label} ${v.percent} · 초기화 ${v.reset} · ${v.updated}`
  }).join('\n')
  return (
    <span className="chip" title={`${accountLabel(account)}\n${tip}`}>
      <b className="ellipsis">{accountLabel(account)}</b>
      {WINDOWS.map((w) => (
        <span key={w.key} className="chip-val">{w.short} {usageView(account.usage?.[w.key], now).percent}</span>
      ))}
    </span>
  )
}

export function TopBar({ snap, now, onOpenSettings, onOpenAccounts }: Props) {
  const api = window.api
  const current = snap.currentProject
  const active = snap.accounts.find((a) => a.id === snap.activeAccountId)
  const others = snap.accounts.filter((a) => a.id !== active?.id)
  const run = (p: Promise<unknown>): void => void p.catch((e: Error) => alert(e.message))

  return (
    <header className="topbar">
      <section className="top-left">
        {snap.projects.length === 0 ? (
          <button className="primary" onClick={() => run(api.addProject())}><Icon name="plus" />추가</button>
        ) : (
          <>
            <Icon name="folder" />
            <select value={current ?? ''} onChange={(e) => run(api.selectProject(e.target.value))} title={current}>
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
          </>
        )}
      </section>

      <section className="top-usage">
        {active && <MainUsage account={active} now={now} />}
        {others.length > 0 && (
          <div className="usage-others">
            {others.map((a) => (
              <OtherUsage key={a.id} account={a} now={now} />
            ))}
          </div>
        )}
      </section>

      <section className="top-right">
        <button className="icon-btn" title="설정" aria-label="설정" onClick={onOpenSettings}><Icon name="gear" size={16} /></button>
        {active ? (
          <button className="account-btn" title={`${accountLabel(active)} (계정 관리)`} onClick={onOpenAccounts}>
            <Icon name="user" />
            <span className="ellipsis">{accountLabel(active)}</span>
          </button>
        ) : (
          <button onClick={onOpenAccounts}><Icon name="user" />계정</button>
        )}
      </section>
    </header>
  )
}
