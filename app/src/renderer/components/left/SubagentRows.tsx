import { Fragment } from 'react'
import type { AgentMeta, Snapshot } from '../../../shared/types'
import { statusView } from '../../format'
import { hasLaterSibling, subagentName, subagentTree } from '../../subagents'
import { Initials, ProviderMark } from '../Initials'
import { subEffort, subModelName } from './agentModels'

interface Props {
  agent: AgentMeta
  snap: Snapshot
  selectedId: string | undefined
  /** 부모 행을 끄는 중 */
  dragging: boolean
  onSelect(id: string): void
}

/** 에이전트 아래의 서브에이전트 행들(읽기 전용). 깊이만큼 들여 쓰고 연결선을 그린다 */
export function SubagentRows({ agent: a, snap, selectedId, dragging, onSelect }: Props) {
  const rows = subagentTree(a.subagents)
  return rows.map(({ sub: s, depth }, i) => {
    const d = Math.min(depth, 4)
    const provider = s.provider ?? a.provider
    const model = subModelName({ provider }, snap, s.model)
    const effort = subEffort({ provider }, snap, s)
    const status = statusView(s.status === 'running' ? 'running' : 'idle')
    return (
      <li key={s.id} className={`agent sub ${provider}${s.id === selectedId ? ' selected' : ''}${dragging ? ' dragging' : ''}`} style={{ marginLeft: d * 20 + 22 }} title={s.type ? `${s.description} (${s.type})` : s.description} onClick={() => onSelect(s.id)}>
        {Array.from({ length: d + 1 }, (_, k) => {
          const own = k === d
          const more = hasLaterSibling(rows, i, k)
          return (
            <Fragment key={k}>
              {(own || more) && <i className="tg" style={{ left: 3 - 20 * (d - k), top: own && (i === 0 || rows[i - 1].depth < depth) ? -12 : -2, bottom: more ? -2 : '50%' }} />}
              {own && <i className="tg h" />}
            </Fragment>
          )
        })}
        <span className="agent-avatar"><Initials name={subagentName(s)} colors={{ fg: a.avatarFg, bg: a.avatarBg }} /></span>
        <span className="agent-info">
          <span className="agent-name"><ProviderMark provider={provider} size={13} />{subagentName(s)}</span>
          <span className="agent-meta">
            {model && <span className="chip ro model" title={`모델: ${model}`}>{model}</span>}
            {effort && <span className="chip ro" title="추론 강도">{effort}</span>}
          </span>
        </span>
        <span className={`status ${status.tone}`}>{status.label}</span>
        <span className="icon-btn ghost sub-gap" aria-hidden />
      </li>
    )
  })
}
