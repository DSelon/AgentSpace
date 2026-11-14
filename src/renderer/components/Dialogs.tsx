import { useState, type ReactNode } from 'react'
import type { Settings, Snapshot } from '../../shared/types'
import { accountLabel } from '../format'
import { Icon } from './Icons'

function Modal({ title, onClose, children }: { title: string; onClose(): void; children: ReactNode }) {
  return (
    <div className="backdrop" onMouseDown={onClose}>
      <div className="modal" onMouseDown={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <strong>{title}</strong>
          <button className="icon-btn" title="닫기" onClick={onClose}><Icon name="close" /></button>
        </div>
        {children}
      </div>
    </div>
  )
}

export function SettingsDialog({ settings, onClose }: { settings: Settings; onClose(): void }) {
  const api = window.api
  const [message, setMessage] = useState(settings.resumeMessage)
  const set = (patch: Partial<Settings>): void => void api.setSettings(patch)

  return (
    <Modal title="설정" onClose={onClose}>
      <label className="check">
        <input type="checkbox" checked={settings.autoSwitch} onChange={(e) => set({ autoSwitch: e.target.checked })} />
        <span>
          자동 계정 전환
          <small className="muted">한도 도달 시 등록 순서대로 다른 계정으로 전환</small>
        </span>
      </label>
      <label className="check">
        <input type="checkbox" checked={settings.autoResume} onChange={(e) => set({ autoResume: e.target.checked })} />
        <span>
          자동 작업 재개
          <small className="muted">한도 초기화 시 이어서 작업</small>
        </span>
      </label>
      <label className="field">
        자동 재개 메시지
        <textarea value={message} onChange={(e) => setMessage(e.target.value)} onBlur={() => message.trim() && set({ resumeMessage: message.trim() })} />
      </label>
    </Modal>
  )
}

export function AccountDialog({ snap, onClose }: { snap: Snapshot; onClose(): void }) {
  const api = window.api
  const [name, setName] = useState('')
  const [notice, setNotice] = useState<string>()
  const run = (p: Promise<unknown>): void => void p.catch((e: Error) => setNotice(e.message))

  return (
    <Modal title="계정 관리" onClose={onClose}>
      <p className="muted">
        계정마다 독립된 로그인 폴더를 사용합니다. '로그인'을 누르면 claude CLI(PATH 필요)의 로그인 창이 열립니다. 계정 순서가 자동 전환 순서입니다.
      </p>
      <ul className="account-list">
        {snap.accounts.map((a, i) => (
          <li key={a.id}>
            <span className="account-order">{i + 1}</span>
            <span className="account-name" title={accountLabel(a)}>
              <span className="ellipsis">{accountLabel(a)}</span>
              {a.id === snap.activeAccountId && <em>사용 중</em>}
              {!a.loggedIn && <small className="warn">로그인 필요</small>}
            </span>
            <button onClick={() => void api.loginAccount(a.id).then((err) => setNotice(err ?? '로그인 창을 확인하세요. 완료되면 상태가 갱신됩니다.'))}>로그인</button>
            <button className="icon-btn" title="상태 새로고침" aria-label="상태 새로고침" onClick={() => run(api.refreshAccount(a.id))}><Icon name="refresh" /></button>
            <button disabled={a.id === snap.activeAccountId} onClick={() => run(api.switchAccount(a.id))}>전환</button>
            <button
              className="danger"
              onClick={() => confirm(`'${a.name}' 계정을 제거할까요? 이 계정의 로그인 정보(앱이 만든 폴더)도 삭제됩니다.`) && run(api.removeAccount(a.id))}
            >
              제거
            </button>
          </li>
        ))}
        {snap.accounts.length === 0 && <li className="muted">등록된 계정이 없습니다.</li>}
      </ul>
      <div className="row">
        <input value={name} placeholder="새 계정 이름" onChange={(e) => setName(e.target.value)} />
        <button
          className="primary"
          disabled={!name.trim()}
          onClick={() => {
            run(api.addAccount(name))
            setName('')
          }}
        >
          계정 추가
        </button>
      </div>
      {notice && <p className="notice">{notice}</p>}
    </Modal>
  )
}
