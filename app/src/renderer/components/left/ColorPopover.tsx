import type { CSSProperties } from 'react'
import { AVATAR_COLORS, type AgentMeta } from '../../../shared/types'
import { pickedSwatch } from '../../avatar'
import { useDialogs } from '../Dialogs'
import { Initials } from '../Initials'
import { Popover } from '../Popover'

/** 배지(초상화) 글자색·배경색 고르기 */
export function ColorPopover({ agent, anchor, onClose }: { agent: AgentMeta; anchor: DOMRect; onClose(): void }) {
  const api = window.api
  const { notify } = useDialogs()
  const run = (p: Promise<unknown>): void => void p.catch((e: Error) => notify(e.message))
  return (
    <Popover anchor={anchor} onClose={onClose} className="color-pop">
      {([['avatarFg', '글자색', 'pc'], ['avatarBg', '배경색', 'pb']] as const).map(([key, label, prefix]) => {
        const picked = pickedSwatch(key === 'avatarFg' ? agent.avatarFg : agent.avatarBg)
        const kind = key === 'avatarFg' ? 'fg' : 'bg'
        return (
          <div key={key} className="color-sec">
            <span className="color-title">{label}</span>
            <div className="color-grid">
              <button
                className={`swatch ${kind} def${picked === 'default' ? ' on' : ''}`}
                title="기본"
                aria-label={`${label} 기본`}
                aria-pressed={picked === 'default'}
                onClick={() => run(api.updateAgent(agent.id, { [key]: null }))}
              />
              {AVATAR_COLORS.map((c) => (
                <button
                  key={c}
                  className={`swatch ${kind}${picked === c ? ' on' : ''}`}
                  style={{ '--sw': `var(--${prefix}-${c})` } as CSSProperties}
                  title={c}
                  aria-label={`${label} ${c}`}
                  aria-pressed={picked === c}
                  onClick={() => run(api.updateAgent(agent.id, { [key]: c }))}
                />
              ))}
            </div>
          </div>
        )
      })}
      <div className="color-foot">
        <span className="color-preview"><Initials name={agent.name} colors={{ fg: agent.avatarFg, bg: agent.avatarBg }} /></span>
        <button disabled={!agent.avatarFg && !agent.avatarBg} onClick={() => run(api.updateAgent(agent.id, { avatarFg: null, avatarBg: null }))}>기본값</button>
      </div>
    </Popover>
  )
}
