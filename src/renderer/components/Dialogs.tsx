import { useState, type ReactNode } from 'react'
import type { LayoutSetting, Settings, Snapshot, ThemeSetting } from '../../shared/types'
import { accountLabel, usageView } from '../format'
import { Icon } from './Icons'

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

const LAYOUTS: { value: LayoutSetting; label: string; icon: 'columns' | 'rows' }[] = [
  { value: 'horizontal', label: '가로', icon: 'columns' },
  { value: 'vertical', label: '세로', icon: 'rows' }
]

function Segmented<T extends string>({ items, value, onChange }: { items: { value: T; label: string; icon: 'monitor' | 'sun' | 'moon' | 'columns' | 'rows' }[]; value: T; onChange(v: T): void }) {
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

export function AccountDialog({ snap, now, onClose }: { snap: Snapshot; now: number; onClose(): void }) {
  const api = window.api
  const [notice, setNotice] = useState<string>()
  const run = (p: Promise<unknown>): void => void p.catch((e: Error) => setNotice(e.message))

  return (
    <Modal title="계정" onClose={onClose}>
      <ul className="account-list">
        {snap.accounts.map((a, i) => {
          const five = usageView(a.usage?.five_hour, now).percent
          const week = usageView(a.usage?.seven_day, now).percent
          return (
            <li key={a.id}>
              <span className="account-order">{i + 1}</span>
              <span className="account-name" title={accountLabel(a)}>
                <span className="ellipsis">{a.loggedIn ? accountLabel(a) : a.name}</span>
                {a.id === snap.activeAccountId && <em>사용 중</em>}
                {!a.loggedIn && <small className="warn">로그인 필요</small>}
              </span>
              <span className="account-usage" title="5시간 / 주간">{five} · {week}</span>
              <button title="전환" disabled={a.id === snap.activeAccountId} onClick={() => run(api.switchAccount(a.id))}><Icon name="swap" />전환</button>
              <button title="로그인" onClick={() => void api.loginAccount(a.id).then((err) => setNotice(err))}><Icon name="login" />로그인</button>
              <button className="icon-btn" title="새로고침" aria-label="새로고침" onClick={() => run(api.refreshAccount(a.id))}><Icon name="refresh" /></button>
              <span className="gap" />
              <button
                className="icon-btn danger"
                title="제거"
                aria-label="제거"
                onClick={() => confirm(`'${a.loggedIn ? accountLabel(a) : a.name}' 계정을 제거할까요? 이 계정의 로그인 정보(앱이 만든 폴더)도 삭제됩니다.`) && run(api.removeAccount(a.id))}
              >
                <Icon name="trash" />
              </button>
            </li>
          )
        })}
        {snap.accounts.length === 0 && <li className="muted"><Icon name="user" />&nbsp;없음</li>}
      </ul>
      <div>
        <button className="primary" onClick={() => run(api.addAccount())}><Icon name="plus" />추가</button>
      </div>
      {notice && <p className="notice">{notice}</p>}
    </Modal>
  )
}
