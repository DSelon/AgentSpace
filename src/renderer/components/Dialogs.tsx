import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react'
import type { Account, LayoutSetting, Settings, Snapshot, ThemeSetting } from '../../shared/types'
import { accountLabel, usageView } from '../format'
import { Icon, type IconName } from './Icons'

function Modal({ title, onClose, children }: { title: string; onClose(): void; children: ReactNode }) {
  return (
    <div className="backdrop" onMouseDown={onClose}>
      <div className="modal" onMouseDown={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <strong>{title}</strong>
          <button className="icon-btn" title="닫기" aria-label="닫기" onClick={onClose}><Icon name="close" /></button>
        </div>
        {children}
      </div>
    </div>
  )
}

const THEMES: { value: ThemeSetting; label: string; icon: 'monitor' | 'sun' | 'moon' }[] = [
  { value: 'system', label: '시스템', icon: 'monitor' },
  { value: 'light', label: '라이트', icon: 'sun' },
  { value: 'dark', label: '다크', icon: 'moon' }
]

const LAYOUTS: { value: LayoutSetting; label: string; icon: IconName }[] = [
  { value: 'horizontal', label: '가로', icon: 'columns' },
  { value: 'vertical', label: '세로', icon: 'rows' },
  { value: 'auto', label: '자동', icon: 'swap' }
]

function Segmented<T extends string>({ items, value, onChange }: { items: { value: T; label: string; icon: IconName }[]; value: T; onChange(v: T): void }) {
  return (
    <div className="seg">
      {items.map((i) => (
        <button key={i.value} className={i.value === value ? 'on' : ''} onClick={() => onChange(i.value)}>
          <Icon name={i.icon} />{i.label}
        </button>
      ))}
    </div>
  )
}

export function SettingsDialog({ settings, onClose }: { settings: Settings; onClose(): void }) {
  const api = window.api
  const [message, setMessage] = useState(settings.resumeMessage)
  const set = (patch: Partial<Settings>): void => void api.setSettings(patch)

  return (
    <Modal title="설정" onClose={onClose}>
      <div className="setting">
        <span><Icon name="sun" />테마</span>
        <Segmented items={THEMES} value={settings.theme} onChange={(theme) => set({ theme })} />
      </div>
      <div className="setting">
        <span><Icon name="columns" />레이아웃</span>
        <Segmented items={LAYOUTS} value={settings.layout} onChange={(layout) => set({ layout })} />
      </div>
      <label className="check">
        <input type="checkbox" checked={settings.autoSwitch} onChange={(e) => set({ autoSwitch: e.target.checked })} />
        자동 계정 전환
      </label>
      <label className="check">
        <input type="checkbox" checked={settings.autoResume} onChange={(e) => set({ autoResume: e.target.checked })} />
        자동 작업 재개
      </label>
      <label className="field">
        자동 재개 메시지
        <textarea value={message} onChange={(e) => setMessage(e.target.value)} onBlur={() => message.trim() && set({ resumeMessage: message.trim() })} />
      </label>
    </Modal>
  )
}

const UsageChips = ({ account, now }: { account: Account; now: number }) => (
  <span className="account-usage">
    {(['five_hour', 'seven_day'] as const).map((k) => {
      const v = usageView(account.usage?.[k], now)
      return (
        <span key={k} className="usage-chip" title={`${k === 'five_hour' ? '5시간' : '주간'} · 초기화 ${v.reset} · ${v.updated}`}>
          {k === 'five_hour' ? '5시간' : '주간'}<b>{v.percent}</b>
        </span>
      )
    })}
  </span>
)

export function AccountDialog({ snap, now, onClose }: { snap: Snapshot; now: number; onClose(): void }) {
  const api = window.api
  const [notice, setNotice] = useState<string>()
  const [order, setOrder] = useState<string[]>() // 드래그 중/저장 반영 전의 표시 순서
  const [dragId, setDragId] = useState<string>()
  const rows = useRef(new Map<string, HTMLLIElement>())
  const run = (p: Promise<unknown>): void => void p.catch((e: Error) => setNotice(e.message))

  const savedIds = snap.accounts.map((a) => a.id).join(',')
  useEffect(() => {
    if (!dragId && order?.join(',') === savedIds) setOrder(undefined)
  }, [savedIds, order, dragId])

  const accounts = order ? order.flatMap((id) => snap.accounts.find((a) => a.id === id) ?? []) : snap.accounts

  // 순서가 바뀌면 DOM 노드가 이동해 포인터 캡처가 풀리므로, 이동/종료는 window에서 받는다.
  const dragStart = (e: PointerEvent<HTMLElement>, id: string): void => {
    e.preventDefault() // 드래그 중 텍스트 선택 방지
    let current = snap.accounts.map((a) => a.id)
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
      if (current.join(',') !== savedIds) run(api.reorderAccounts(current).catch((e) => { setOrder(undefined); throw e }))
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', up)
  }

  const add = (): void => {
    setNotice(undefined)
    void api.addAccount().then((err) => setNotice(err || undefined)).catch((e: Error) => setNotice(e.message))
  }

  return (
    <Modal title="계정" onClose={onClose}>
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
              {a.id === snap.activeAccountId && <em>사용 중</em>}
              {!a.loggedIn && <small className="warn">로그인 필요</small>}
            </span>
            <UsageChips account={a} now={now} />
            <button title="전환" disabled={a.id === snap.activeAccountId} onClick={() => run(api.switchAccount(a.id))}><Icon name="swap" />전환</button>
            <button className="icon-btn" title="새로고침" aria-label="새로고침" onClick={() => run(api.refreshAccount(a.id))}><Icon name="refresh" /></button>
            <button className="icon-btn danger" title="제거" aria-label="제거" onClick={() => run(api.removeAccount(a.id))}><Icon name="trash" /></button>
          </li>
        ))}
        {accounts.length === 0 && <li className="muted"><Icon name="user" />&nbsp;없음</li>}
      </ul>
      <div className="add-row">
        {snap.addingAccount ? (
          <>
            <button className="primary" disabled><Icon name="refresh" className="spin" />로그인 중</button>
            <button className="icon-btn" title="취소" aria-label="취소" onClick={() => run(api.cancelAddAccount())}><Icon name="close" /></button>
          </>
        ) : (
          <button className="primary" onClick={add}><Icon name="plus" />추가</button>
        )}
      </div>
      {notice && <p className="notice">{notice}</p>}
    </Modal>
  )
}
