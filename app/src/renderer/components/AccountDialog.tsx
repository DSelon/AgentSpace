import { useState } from 'react'
import { accountLabel } from '../../core/accountLabel'
import { stripIpcError } from '../../core/ipcError'
import { planTier } from '../../core/plan'
import { PROVIDER_LABEL } from '../../shared/providers'
import type { Account, Provider, Snapshot, UsageWindow } from '../../shared/types'
import { levelClass, secondaryUsage, shownUsage, usageProblem, usageView } from '../usage'
import { useDragReorder } from '../useDragReorder'
import { Modal } from './Dialogs'
import { Icon, ProviderIcon } from './Icons'
import { shortUsageLabel, UsageLabel } from './UsageLabel'

const UsageChip = ({ label, all, window, now, failedAt, groupLabel }: { label: string; all: string[]; window: UsageWindow | undefined; now: number; failedAt?: number; groupLabel?: string }) => {
  const v = usageView(window, now, failedAt)
  const titlePrefix = groupLabel ? `${groupLabel} ${label}` : label
  return (
    <span className={`usage-chip${levelClass(v.value)}${v.unconfirmed ? ' unconfirmed' : ''}`} title={`${titlePrefix} · ${v.updated}`}>
      <UsageLabel label={label} all={all} className="chip-label" /><b>{v.percent}</b>
      {v.unconfirmed && <Icon name="alert" size={10} className="usage-warn" />}
      <span className="chip-reset"><Icon name="clock" size={10} /><span className="reset-time">{v.reset}</span></span>
    </span>
  )
}

const UsageChips = ({ provider, account, now, problem, expanded, onToggle }: {
  provider: Provider
  account: Account
  now: number
  problem: ReturnType<typeof usageProblem>
  expanded: boolean
  onToggle(): void
}) => {
  const windows = shownUsage(provider, account.usage)
  const secondary = secondaryUsage(provider, account.usage)
  const labels = windows.map((w) => w.label)
  if (problem?.kind === 'blocked') {
    return <span className="account-usage" />
  }
  if (problem?.kind === 'failed') {
    return (
      <span className="account-usage">
        <span className="usage-chip failed" title={problem.title}>
          <Icon name="alert" size={12} />{problem.label}
        </span>
      </span>
    )
  }
  const secTitle = secondary.map((s) => shortUsageLabel(s.group)).join('·')
  const toggleLabel = `${secTitle} 사용량 ${expanded ? '접기' : '보기'}`
  return (
    <span className="account-usage-col">
      <span className="usage-row">
        {secondary.length > 0 && (
          <button
            type="button"
            className={`icon-btn usage-toggle${expanded ? ' open' : ''}`}
            aria-expanded={expanded}
            aria-label={toggleLabel}
            title={toggleLabel}
            onClick={onToggle}
          >
            <Icon name="chevron" size={14} />
          </button>
        )}
        <span className="account-usage">
          {windows.map(({ key, label, window }) => (
            <UsageChip key={key} label={label} all={labels} window={window} now={now} failedAt={account.usageFailedAt} />
          ))}
        </span>
      </span>
      {expanded && secondary.map(({ group, items }) => {
        const gLabel = shortUsageLabel(group)
        const secLabels = items.map((w) => w.label)
        return (
          <span key={group} className="usage-secondary-group">
            <span className="usage-sec-group">{gLabel}</span>
            <span className="account-usage secondary">
              {items.map(({ key, label, window }) => (
                <UsageChip key={key} label={label} all={secLabels} window={window} now={now} failedAt={account.usageFailedAt} groupLabel={gLabel} />
              ))}
            </span>
          </span>
        )
      })}
    </span>
  )
}

interface SectionProps {
  provider: Provider
  accounts: Account[]
  activeId: string | undefined
  adding: boolean
  now: number
  refreshing: string[]
  onRefresh(id: string): void
  /** false이면 이 제공자의 실행 파일이 없어 계정을 추가할 수 없다('설치 필요' 표시) */
  installed?: boolean
}

/** 한 제공자의 계정 목록(순서 끌기, 전환, 새로고침, 제거)과 추가 버튼. 제공자마다 목록·활성 계정이 따로다 */
function AccountSection({ provider, accounts: saved, activeId, adding, now, refreshing, onRefresh, installed = true }: SectionProps) {
  const api = window.api
  const [notice, setNotice] = useState<string>()
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  const showError = (e: Error): void => setNotice(stripIpcError(e.message))
  const run = (p: Promise<unknown>): void => void p.catch(showError)
  const drag = useDragReorder(saved.map((a) => a.id), (ids) => api.reorderAccounts(ids, provider), showError)
  const accounts = drag.order ? drag.order.flatMap((id) => saved.find((a) => a.id === id) ?? []) : saved

  const add = (): void => {
    setNotice(undefined)
    void api.addAccount(provider).then((err) => setNotice(err || undefined)).catch(showError)
  }

  return (
    <section className={`acct-sec ${provider}`}>
      <h4 className="acct-title"><ProviderIcon provider={provider} size={16} tint />{PROVIDER_LABEL[provider]}</h4>
      <ul className="account-list">
        {accounts.map((a, i) => {
          const problem = usageProblem(a, shownUsage(provider, a.usage).length)
          const showPlan = problem?.kind !== 'blocked' && !!a.plan
          const isActive = a.id === activeId
          const needLogin = !a.loggedIn
          const hasBadges = showPlan || isActive || needLogin
          return (
            <li key={a.id} ref={drag.rowRef(a.id)} className={a.id === drag.dragId ? 'dragging' : undefined}>
              <span
                className="drag-handle"
                title="끌어서 순서 변경"
                onPointerDown={(e) => drag.startFromHandle(e, a.id)}
              >
                <Icon name="grip" size={16} />
              </span>
              <span className="account-order">{i + 1}</span>
              <span className="account-name" title={accountLabel(a)}>
                <span className="ellipsis">{a.loggedIn ? accountLabel(a) : a.name}</span>
                {hasBadges && (
                  <span className="account-badges">
                    {showPlan && a.plan && (
                      <span className={`account-badge plan-${planTier(a.plan.name)}`} title={`요금제 · ${a.plan.detail ?? a.plan.name}`}>
                        {a.plan.name}
                      </span>
                    )}
                    {isActive && <em>사용 중</em>}
                    {needLogin && <small className="warn">로그인 필요</small>}
                  </span>
                )}
              </span>
              <UsageChips
                provider={provider}
                account={a}
                now={now}
                problem={problem}
                expanded={!!expanded[a.id]}
                onToggle={() => setExpanded((prev) => ({ ...prev, [a.id]: !prev[a.id] }))}
              />
              <button title="전환" disabled={isActive} onClick={() => run(api.switchAccount(a.id))}><Icon name="swap" />전환</button>
              <button className="icon-btn" title="새로고침" aria-label="새로고침" disabled={refreshing.includes(a.id)} onClick={() => onRefresh(a.id)}><Icon name="refresh" className={refreshing.includes(a.id) ? 'spin' : undefined} /></button>
              <button className="icon-btn danger" title="제거" aria-label="제거" onClick={() => run(api.removeAccount(a.id))}><Icon name="trash" /></button>
            </li>
          )
        })}
        {accounts.length === 0 && <li className="muted"><Icon name="user" />&nbsp;없음</li>}
      </ul>
      <div className="add-row">
        {adding ? (
          <>
            <button className="primary" disabled><Icon name="refresh" className="spin" />로그인 중</button>
            <button className="icon-btn" title="취소" aria-label="취소" onClick={() => run(api.cancelAddAccount(provider))}><Icon name="close" /></button>
          </>
        ) : (
          <>
            <button className="primary" disabled={!installed} onClick={add}><Icon name="plus" />추가</button>
            {!installed && <span className="install-need" title="Antigravity CLI(agy)를 설치해야 합니다"><Icon name="alert" size={13} />설치 필요</span>}
          </>
        )}
      </div>
      {notice && <p className="notice">{notice}</p>}
    </section>
  )
}

export function AccountDialog({ snap, now, refreshing, onRefresh, onClose }: { snap: Snapshot; now: number; refreshing: string[]; onRefresh(id: string): void; onClose(): void }) {
  return (
    <Modal title="계정" wide onClose={onClose}>
      <AccountSection provider="claude" accounts={snap.accounts} activeId={snap.activeAccountId} adding={snap.addingAccount} now={now} refreshing={refreshing} onRefresh={onRefresh} />
      <hr className="acct-divider" />
      <AccountSection provider="codex" accounts={snap.codexAccounts} activeId={snap.activeCodexAccountId} adding={snap.addingCodexAccount} now={now} refreshing={refreshing} onRefresh={onRefresh} />
      <hr className="acct-divider" />
      <AccountSection provider="antigravity" accounts={snap.antigravityAccounts} activeId={snap.activeAntigravityAccountId} adding={snap.addingAntigravityAccount} now={now} refreshing={refreshing} onRefresh={onRefresh} installed={snap.agyInstalled} />
    </Modal>
  )
}
