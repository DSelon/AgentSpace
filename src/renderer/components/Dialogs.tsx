import { actorLabel } from '../../core/actor'
import { createContext, useContext, useEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react'
import { PROVIDER_LABEL, type Account, type ActivityEntry, type LayoutSetting, type Provider, type Settings, type Snapshot, type ThemeSetting } from '../../shared/types'
import { orderedUsage } from '../../core/limits'
import { accountLabel, levelClass, LOG_KINDS, usageView } from '../format'
import { Icon, ProviderIcon, type IconName } from './Icons'
import { Initials, ProviderMark } from './Initials'
import { UsageLabel } from './UsageLabel'

const modalStack: object[] = [] // 겹쳐 열린 모달 중 맨 위 것만 Esc로 닫는다
export const modalOpen = (): boolean => modalStack.length > 0

export function Modal({ title, onClose, wide, small, children }: { title: string; onClose(): void; wide?: boolean; small?: boolean; children: ReactNode }) {
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  useEffect(() => {
    const id = {}
    modalStack.push(id)
    const key = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && modalStack[modalStack.length - 1] === id) closeRef.current()
    }
    window.addEventListener('keydown', key)
    return () => {
      window.removeEventListener('keydown', key)
      modalStack.splice(modalStack.indexOf(id), 1)
    }
  }, [])
  return (
    <div className="backdrop" onMouseDown={onClose}>
      <div className={wide ? 'modal wide' : small ? 'modal small' : 'modal'} onMouseDown={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <strong>{title}</strong>
          <button className="icon-btn" title="닫기" aria-label="닫기" onClick={onClose}><Icon name="close" /></button>
        </div>
        {children}
      </div>
    </div>
  )
}

interface Ask { title?: string; confirmLabel?: string; danger?: boolean }
interface Dialogs {
  /** 알림(오류 포함). 닫으면 끝난다. */
  notify(message: string, title?: string): Promise<void>
  /** 확인. 확인하면 true, 취소·Esc·바깥 클릭이면 false */
  ask(message: string, opts?: Ask): Promise<boolean>
}
interface Request extends Ask { message: string; confirm: boolean; resolve(ok: boolean): void }

const DialogsContext = createContext<Dialogs | null>(null)

export function useDialogs(): Dialogs {
  const d = useContext(DialogsContext)
  if (!d) throw new Error('DialogProvider 안에서만 쓸 수 있습니다')
  return d
}

/** 앱 전체의 알림/확인 창. 여러 개가 겹치면 차례로 하나씩 보여준다. */
export function DialogProvider({ children }: { children: ReactNode }) {
  const [queue, setQueue] = useState<Request[]>([])
  const api = useRef<Dialogs>({
    notify: (message, title) => new Promise<void>((resolve) => setQueue((q) => [...q, { message, title: title ?? '오류', confirm: false, resolve: () => resolve() }])),
    ask: (message, opts) => new Promise<boolean>((resolve) => setQueue((q) => [...q, { message, ...opts, confirm: true, resolve }]))
  })
  const cur = queue[0]
  const close = (ok: boolean): void => {
    cur.resolve(ok)
    setQueue((q) => q.slice(1))
  }
  return (
    <DialogsContext.Provider value={api.current}>
      {children}
      {cur && (
        <Modal key={queue.length + cur.message} title={cur.title ?? '확인'} small onClose={() => close(false)}>
          <p className="dialog-msg">{cur.message}</p>
          <div className="dialog-actions">
            {cur.confirm && <button autoFocus={cur.danger} onClick={() => close(false)}>취소</button>}
            <button className={cur.danger ? 'danger solid' : 'primary'} autoFocus={!cur.danger} onClick={() => close(true)}>{cur.confirmLabel ?? '확인'}</button>
          </div>
        </Modal>
      )}
    </DialogsContext.Provider>
  )
}

export function LogDialog({ entry, onClose }: { entry: ActivityEntry; onClose(): void }) {
  const kind = LOG_KINDS.find((k) => k.kind === entry.kind)
  return (
    <Modal title="로그" onClose={onClose}>
      <div className="detail">
        <span className={`detail-icon ${entry.kind}`}><Icon name={kind?.icon ?? 'alert'} size={18} /></span>
        <p className="detail-text">{entry.text}</p>
      </div>
      <div className="detail-meta">
        <span><Icon name="clock" />{new Date(entry.ts).toLocaleString()}</span>
        <span><Initials name={entry.sub ?? entry.agentName} colorOf={entry.agentName} /><ProviderMark name={entry.agentName} provider={entry.provider} size={13} />{actorLabel(entry)}</span>
      </div>
    </Modal>
  )
}

const THEMES: { value: ThemeSetting; label: string; icon: 'monitor' | 'sun' | 'moon' }[] = [
  { value: 'system', label: '시스템', icon: 'monitor' },
  { value: 'light', label: '라이트', icon: 'sun' },
  { value: 'dark', label: '다크', icon: 'moon' }
]

const LAYOUTS: { value: LayoutSetting; label: string; icon: IconName }[] = [
  { value: 'auto', label: '자동', icon: 'swap' },
  { value: 'horizontal', label: '가로', icon: 'columns' },
  { value: 'vertical', label: '세로', icon: 'rows' }
]

function Segmented<T extends string>({ items, value, onChange }: { items: { value: T; label: string; icon: IconName }[]; value: T; onChange(v: T): void }) {
  return (
    <div className="seg fixed">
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
  const [codexMessage, setCodexMessage] = useState(settings.codexResumeMessage)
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
      <fieldset className="setting-group claude">
        <legend><ProviderIcon provider="claude" size={15} tint />{PROVIDER_LABEL.claude}</legend>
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
      </fieldset>
      <fieldset className="setting-group codex">
        <legend><ProviderIcon provider="codex" size={15} tint />{PROVIDER_LABEL.codex}</legend>
        <label className="check">
          <input type="checkbox" checked={settings.codexAutoSwitch} onChange={(e) => set({ codexAutoSwitch: e.target.checked })} />
          자동 계정 전환
        </label>
        <label className="check">
          <input type="checkbox" checked={settings.codexAutoResume} onChange={(e) => set({ codexAutoResume: e.target.checked })} />
          자동 작업 재개
        </label>
        <label className="field">
          자동 재개 메시지
          <textarea value={codexMessage} onChange={(e) => setCodexMessage(e.target.value)} onBlur={() => codexMessage.trim() && set({ codexResumeMessage: codexMessage.trim() })} />
        </label>
      </fieldset>
    </Modal>
  )
}

const UsageChips = ({ account, now }: { account: Account; now: number }) => {
  const windows = orderedUsage(account.usage)
  const labels = windows.map((w) => w.label)
  return (
    <span className="account-usage">
      {windows.map(({ key, label, window }) => {
        const v = usageView(window, now)
        return (
          <span key={key} className={`usage-chip${levelClass(v.value)}`} title={`${label} · ${v.updated}`}>
            <UsageLabel label={label} all={labels} className="chip-label" /><b>{v.percent}</b>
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
}

/** 한 제공자의 계정 목록(순서 끌기, 전환, 새로고침, 제거)과 추가 버튼. 제공자마다 목록·활성 계정이 따로다 */
function AccountSection({ provider, accounts: saved, activeId, adding, now, refreshing, onRefresh }: SectionProps) {
  const api = window.api
  const [notice, setNotice] = useState<string>()
  const [order, setOrder] = useState<string[]>() // 드래그 중/저장 반영 전의 표시 순서
  const [dragId, setDragId] = useState<string>()
  const rows = useRef(new Map<string, HTMLLIElement>())
  const run = (p: Promise<unknown>): void => void p.catch((e: Error) => setNotice(e.message))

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
    void api.addAccount(provider).then((err) => setNotice(err || undefined)).catch((e: Error) => setNotice(e.message))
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
            <UsageChips account={a} now={now} />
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
          <button className="primary" onClick={add}><Icon name="plus" />추가</button>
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
    </Modal>
  )
}
