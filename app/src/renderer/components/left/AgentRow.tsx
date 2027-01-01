import { useState } from 'react'
import type { AgentMeta, Snapshot } from '../../../shared/types'
import { statusView } from '../../format'
import type { useDragReorder } from '../../useDragReorder'
import { useDialogs } from '../Dialogs'
import { Icon } from '../Icons'
import { Initials, ProviderMark } from '../Initials'
import { effortChoices, modelName } from './agentModels'
import type { PopState } from './popState'

interface Props {
  agent: AgentMeta
  snap: Snapshot
  selected: boolean
  onSelect(id: string): void
  pops: PopState
  drag: ReturnType<typeof useDragReorder>
}

/** 에이전트 한 행: 배지 색 버튼, 이름(더블클릭으로 변경), 모델·추론 강도 칩, 상태, 삭제 */
export function AgentRow({ agent: a, snap, selected, onSelect, pops, drag }: Props) {
  const api = window.api
  const { notify } = useDialogs()
  const run = (p: Promise<unknown>): void => void p.catch((e: Error) => notify(e.message))
  const [editing, setEditing] = useState(false)
  const [editName, setEditName] = useState('')
  const model = modelName(a, snap, a.modelSetting)
  const status = statusView(a.status, a.awaiting)

  const commitRename = (): void => {
    setEditing(false)
    if (editName.trim()) run(api.renameAgent(a.id, editName))
  }

  return (
    <li
      ref={drag.rowRef(a.id)}
      className={`agent ${a.provider}${selected ? ' selected' : ''}${a.id === drag.dragId ? ' dragging' : ''}`}
      onPointerDown={(e) => drag.start(e, a.id)}
      onClick={() => { if (!drag.wasDragged()) onSelect(a.id) }}
    >
      <button className="agent-avatar pick" data-pop-trigger title="배지 색" aria-label="배지 색" onClick={(e) => pops.open(e, 'color', a.id)}><Initials name={a.name} colors={{ fg: a.avatarFg, bg: a.avatarBg }} /></button>
      <span className="agent-info">
        {editing ? (
          <input
            autoFocus
            value={editName}
            onClick={(e) => e.stopPropagation()}
            onChange={(e) => setEditName(e.target.value)}
            onBlur={commitRename}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commitRename()
              if (e.key === 'Escape') setEditing(false)
            }}
          />
        ) : (
          <span className="agent-name" onDoubleClick={() => { setEditing(true); setEditName(a.name) }} title={`${a.name} (더블클릭으로 이름 변경)`}>
            <ProviderMark provider={a.provider} size={13} />{a.name}
          </span>
        )}
        <span className="agent-meta">
          {model && (
            <button className="chip model" data-pop-trigger title={`모델: ${model} (다음 실행부터 적용)`} onClick={(e) => pops.open(e, 'model', a.id)}>
              <span>{model}</span><Icon name="down" size={10} />
            </button>
          )}
          {effortChoices(a, snap).length > 0 ? (
            (a.effortSetting || a.provider !== 'antigravity') && (
              <button className="chip" data-pop-trigger title="추론 강도 (다음 실행부터 적용)" onClick={(e) => pops.open(e, 'effort', a.id)}>
                {a.effortSetting || '기본'}<Icon name="down" size={10} />
              </button>
            )
          ) : (
            (a.effortSetting || a.provider !== 'antigravity') && (
              <span className="chip ro" title="추론 강도">{a.effortSetting || '기본'}</span>
            )
          )}
        </span>
      </span>
      <span className={`status ${status.tone}`}>{status.label}</span>
      <button
        className="icon-btn ghost"
        title="에이전트 삭제"
        aria-label="에이전트 삭제"
        onClick={(e) => {
          e.stopPropagation()
          run(api.deleteAgent(a.id))
        }}
      >
        <Icon name="trash" size={13} />
      </button>
    </li>
  )
}
