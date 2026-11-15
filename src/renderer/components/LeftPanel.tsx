import { useState } from 'react'
import type { Snapshot } from '../../shared/types'
import { agentModelLine, formatTime, STATUS_LABEL } from '../format'
import { Icon } from './Icons'

interface Props {
  snap: Snapshot
  selectedId: string | undefined
  onSelect(id: string): void
}

export function LeftPanel({ snap, selectedId, onSelect }: Props) {
  const api = window.api
  const [newName, setNewName] = useState('')
  const [editingId, setEditingId] = useState<string>()
  const [editName, setEditName] = useState('')
  const run = (p: Promise<unknown>): void => void p.catch((e: Error) => alert(e.message))
  const hasProject = !!snap.currentProject

  const create = (): void => {
    void api
      .createAgent(newName)
      .then((id) => {
        setNewName('')
        onSelect(id)
      })
      .catch((e: Error) => alert(e.message))
  }

  const commitRename = (id: string): void => {
    setEditingId(undefined)
    if (editName.trim()) run(api.renameAgent(id, editName))
  }

  return (
    <aside className="left">
      <section className="agents">
        <h3>에이전트 <span className="count">{snap.agents.length}</span></h3>
        <div className="row">
          <input
            value={newName}
            placeholder="새 에이전트"
            disabled={!hasProject}
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && create()}
          />
          <button className="primary" disabled={!hasProject} onClick={create}><Icon name="plus" />생성</button>
        </div>
        <ul className="agent-list">
          {snap.agents.map((a) => (
            <li key={a.id} className={a.id === selectedId ? 'agent selected' : 'agent'} onClick={() => onSelect(a.id)}>
              <span className="agent-avatar"><Icon name="bot" size={16} /></span>
              <span className="agent-info">
                {editingId === a.id ? (
                  <input
                    autoFocus
                    value={editName}
                    onClick={(e) => e.stopPropagation()}
                    onChange={(e) => setEditName(e.target.value)}
                    onBlur={() => commitRename(a.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') commitRename(a.id)
                      if (e.key === 'Escape') setEditingId(undefined)
                    }}
                  />
                ) : (
                  <span className="agent-name" onDoubleClick={() => { setEditingId(a.id); setEditName(a.name) }} title="더블클릭으로 이름 변경">
                    {a.name}
                  </span>
                )}
                <span className="agent-meta" title="모델 · 추론 강도">{agentModelLine(a.model, a.effort)}</span>
              </span>
              <span className={`status ${a.status}`}>{STATUS_LABEL[a.status]}</span>
              <button
                className="icon-btn ghost"
                title="에이전트 삭제"
                onClick={(e) => {
                  e.stopPropagation()
                  if (confirm(`'${a.name}' 에이전트를 삭제할까요? 대화 기록이 사라집니다.`)) run(api.deleteAgent(a.id))
                }}
              >
                <Icon name="trash" size={13} />
              </button>
            </li>
          ))}
          {hasProject && snap.agents.length === 0 && <li className="empty-li"><Icon name="bot" size={22} /></li>}
          {!hasProject && <li className="empty-li"><Icon name="folder" size={22} /></li>}
        </ul>
      </section>
      <section className="log">
        <h3>활동 로그</h3>
        <ul className="log-list">
          {[...snap.logs].reverse().map((l) => (
            <li key={l.id} title={`${formatTime(l.ts)} ${l.text} - ${l.agentName}`}>
              <span className="log-time">{formatTime(l.ts)}</span>
              <span className="log-text">{l.text}</span>
              <span className="log-agent">{l.agentName}</span>
            </li>
          ))}
          {snap.logs.length === 0 && <li className="empty-li">—</li>}
        </ul>
      </section>
    </aside>
  )
}
