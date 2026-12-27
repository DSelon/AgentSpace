import { useState } from 'react'
import type { LayoutSetting, Settings, ThemeSetting } from '../../shared/types'
import { Modal } from './Dialogs'
import { Icon, type IconName } from './Icons'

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
  const set = (patch: Partial<Settings>): void => void api.setSettings(patch)

  return (
    <Modal title="설정" className="settings-modal" onClose={onClose}>
      <div className="setting">
        <span><Icon name="sun" />테마</span>
        <Segmented items={THEMES} value={settings.theme} onChange={(theme) => set({ theme })} />
      </div>
      <div className="setting">
        <span><Icon name="columns" />레이아웃</span>
        <Segmented items={LAYOUTS} value={settings.layout} onChange={(layout) => set({ layout })} />
      </div>
      <label className="setting">
        <span><Icon name="swap" />자동 계정 전환</span>
        <input type="checkbox" className="switch" checked={settings.autoSwitch} onChange={(e) => set({ autoSwitch: e.target.checked })} />
      </label>
      <label className="setting">
        <span><Icon name="refresh" />자동 작업 재개</span>
        <input type="checkbox" className="switch" checked={settings.autoResume} onChange={(e) => set({ autoResume: e.target.checked })} />
      </label>
      <label className="setting stacked">
        <span><Icon name="chat" />자동 재개 메시지</span>
        <textarea value={message} onChange={(e) => setMessage(e.target.value)} onBlur={() => message.trim() && set({ resumeMessage: message.trim() })} />
      </label>
    </Modal>
  )
}
