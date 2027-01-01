import { useEffect, useRef, useState, type PointerEvent } from 'react'
import { stripIpcError } from '../../core/ipcError'
import { PROVIDER_LABEL } from '../../shared/providers'
import type { Account, Provider, Snapshot } from '../../shared/types'
import { accountLabel, blockedTitle, failedTitle, levelClass, shownUsage, usageView } from '../format'
import { Modal } from './Dialogs'
import { Icon, ProviderIcon } from './Icons'
import { UsageLabel } from './UsageLabel'

const UsageChips = ({ provider, account, now }: { provider: Provider; account: Account; now: number }) => {
  const { subscriptionBlockedAt: blocked, usageFailedAt: failed } = account
  const windows = shownUsage(provider, account.usage)
  const labels = windows.map((w) => w.label)
  if (blocked !== undefined || (windows.length === 0 && failed !== undefined)) {
    return (
      <span className="account-usage">
        <span className={`usage-chip ${blocked !== undefined ? 'blocked' : 'failed'}`} title={blocked !== undefined ? blockedTitle(blocked) : failedTitle(failed!)}>
          <Icon name="alert" size={12} />{blocked !== undefined ? '구독 만료' : '조회 실패'}
        </span>
      </span>
    )
  }
  return (
    <span className="account-usage">
      {windows.map(({ key, label, window }) => {
        const v = usageView(window, now, failed)
        return (
          <span key={key} className={`usage-chip${levelClass(v.value)}${v.unconfirmed ? ' unconfirmed' : ''}`} title={`${label} · ${v.updated}`}>
            <UsageLabel label={label} all={labels} className="chip-label" /><b>{v.percent}</b>
            {v.unconfirmed && <Icon name="alert" size={10} className="usage-warn" />}
            <span className="chip-reset"><Icon name="clock" size={10} /><span className="reset-time">{v.reset}</span></span>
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
  const [order, setOrder] = useState<string[]>() // 드래그 중/저장 반영 전의 표시 순서
  const [dragId, setDragId] = useState<string>()
  const rows = useRef(new Map<string, HTMLLIElement>())
  const run = (p: Promise<unknown>): void => void p.catch((e: Error) => setNotice(stripIpcError(e.message)))

  const savedIds = saved.map((a) => a.id).join(',')
  useEffect(() => {
    if (!dragId && order?.join(',') === savedIds) setOrder(undefined)
  }, [savedIds, order, dragId])

  const accounts = order ? order.flatMap((id) => saved.find((a) => a.id === id) ?? []) : saved

  // 순서가 바뀌면 DOM 노드가 이동해 포인터 캡처가 풀리므로, 이동/종료는 window에서 받는다.
  const dragStart = (e: PointerEvent<HTMLElement>, id: string): void => {
    e.preventDefault() // 드래그 중 텍스트 선택 방지
    let current = saved.map((a) => a.id)
    setDragId(id)
    setOrder(current)
    const move = (ev: globalThis.PointerEvent): void => {
      const others = current.filter((x) => x !== id)
      const target = others.filter((o) => {
        const r = rows.current.get(o)?.getBoundingClientRect()
        return r && ev.clientY > r.top + r.height / 2
      }).length
      const next = [...others.slice(0, target), id, ...others.slice(target)]
      if (next.join(',') !== current.join(',')) {
        current = next
        setOrder(next)
      }
    }
    const up = (): void => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', up)
      setDragId(undefined)
      if (current.join(',') !== savedIds) run(api.reorderAccounts(current, provider).catch((e) => { setOrder(undefined); throw e }))
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', up)
  }

  const add = (): void => {
    setNotice(undefined)
    void api.addAccount(provider).then((err) => setNotice(err || undefined)).catch((e: Error) => setNotice(stripIpcError(e.message)))
  }

  return (
    <section className={`acct-sec ${provider}`}>
      <h4 className="acct-title"><ProviderIcon provider={provider} size={16} tint />{PROVIDER_LABEL[provider]}</h4>
      <ul className="account-list">
        {accounts.map((a, i) => (
          <li key={a.id} ref={(el) => { if (el) rows.current.set(a.id, el); else rows.current.delete(a.id) }} className={a.id === dragId ? 'dragging' : undefined}>
            <span
              className="drag-handle"
              title="끌어서 순서 변경"
              onPointerDown={(e) => dragStart(e, a.id)}
            >
              <Icon name="grip" size={16} />
            </span>
            <span className="account-order">{i + 1}</span>
            <span className="account-name" title={accountLabel(a)}>
              <span className="ellipsis">{a.loggedIn ? accountLabel(a) : a.name}</span>
              {a.id === activeId && <em>사용 중</em>}
              {!a.loggedIn && <small className="warn">로그인 필요</small>}
            </span>
            <UsageChips provider={provider} account={a} now={now} />
            <button title="전환" disabled={a.id === activeId} onClick={() => run(api.switchAccount(a.id))}><Icon name="swap" />전환</button>
            <button className="icon-btn" title="새로고침" aria-label="새로고침" disabled={refreshing.includes(a.id)} onClick={() => onRefresh(a.id)}><Icon name="refresh" className={refreshing.includes(a.id) ? 'spin' : undefined} /></button>
            <button className="icon-btn danger" title="제거" aria-label="제거" onClick={() => run(api.removeAccount(a.id))}><Icon name="trash" /></button>
          </li>
        ))}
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
