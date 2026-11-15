import { useState, type MouseEvent } from 'react'
import { AVATAR_PRESETS, EFFORT_LEVELS, MODEL_CHOICES, type ActivityEntry, type ActivityKind, type AgentMeta, type AgentPatch, type Snapshot } from '../../shared/types'
import { effortLabel, formatTime, LOG_KINDS, modelLabel, STATUS_LABEL } from '../format'
import { LogDialog } from './Dialogs'
import { Icon } from './Icons'
import { Popover } from './Popover'

interface Props {
  snap: Snapshot
  selectedId: string | undefined
  onSelect(id: string): void
}

type Pop = { kind: 'avatar' | 'model' | 'effort'; id: string; rect: DOMRect }

const KIND_ICON = Object.fromEntries(LOG_KINDS.map((k) => [k.kind, k])) as Record<ActivityKind, (typeof LOG_KINDS)[number]>
const cap = (s: string): string => s[0].toUpperCase() + s.slice(1)

export function LeftPanel({ snap, selectedId, onSelect }: Props) {
  const api = window.api
  const [newName, setNewName] = useState('')
  const [editingId, setEditingId] = useState<string>()
  const [editName, setEditName] = useState('')
  const [pop, setPop] = useState<Pop>()
  const [filter, setFilter] = useState<ActivityKind[]>([]) // 비어 있으면 전체 표시
  const [detail, setDetail] = useState<ActivityEntry>()
  const run = (p: Promise<unknown>): void => void p.catch((e: Error) => alert(e.message))
  const hasProject = !!snap.currentProject
  const popAgent = pop && snap.agents.find((a) => a.id === pop.id)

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

  const open = (e: MouseEvent<HTMLElement>, kind: Pop['kind'], id: string): void => {
    e.stopPropagation()
    setPop({ kind, id, rect: e.currentTarget.getBoundingClientRect() })
  }
  const update = (id: string, patch: AgentPatch): void => {
    setPop(undefined)
    run(api.updateAgent(id, patch))
  }
  const toggleKind = (k: ActivityKind): void => setFilter((f) => (f.includes(k) ? f.filter((x) => x !== k) : [...f, k]))
  const logs = [...snap.logs].reverse().filter((l) => filter.length === 0 || filter.includes(l.kind))

  const option = (on: boolean, label: string, onPick: () => void) => (
    <button key={label} className={on ? 'opt on' : 'opt'} onClick={onPick}>
      <span>{label}</span>
      {on && <Icon name="check" size={12} />}
    </button>
  )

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
          {snap.agents.map((a: AgentMeta) => (
            <li key={a.id} className={a.id === selectedId ? 'agent selected' : 'agent'} onClick={() => onSelect(a.id)}>
              <button className="agent-avatar" title="초상화 변경" aria-label="초상화 변경" onClick={(e) => open(e, 'avatar', a.id)}>
                {a.avatar ? <span className="emoji">{a.avatar}</span> : <Icon name="bot" size={16} />}
              </button>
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
                <span className="agent-meta">
                  <button className="chip" title="모델 (다음 실행부터 적용)" onClick={(e) => open(e, 'model', a.id)}>
                    {modelLabel(a.modelSetting, a.model)}<Icon name="down" size={10} />
                  </button>
                  <button className="chip" title="추론 강도 (다음 실행부터 적용)" onClick={(e) => open(e, 'effort', a.id)}>
                    {effortLabel(a.effortSetting, a.effort)}<Icon name="down" size={10} />
                  </button>
                </span>
              </span>
              <span className={`status ${a.status}`}>{STATUS_LABEL[a.status]}</span>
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
          ))}
          {hasProject && snap.agents.length === 0 && <li className="empty-li"><Icon name="bot" size={22} /></li>}
          {!hasProject && <li className="empty-li"><Icon name="folder" size={22} /></li>}
        </ul>
      </section>
      <section className="log">
        <h3>
          활동 로그
          <span className="log-filter">
            {LOG_KINDS.map((k) => (
              <button key={k.kind} className={filter.includes(k.kind) ? `icon-btn kind on ${k.kind}` : `icon-btn kind ${k.kind}`} title={k.label} aria-label={k.label} aria-pressed={filter.includes(k.kind)} onClick={() => toggleKind(k.kind)}>
                <Icon name={k.icon} size={12} />
              </button>
            ))}
          </span>
        </h3>
        <ul className="log-list">
          {logs.map((l) => (
            <li key={l.id} className="log-item" onClick={() => setDetail(l)}>
              <span className="log-time">{formatTime(l.ts)}</span>
              <span className={`log-kind ${l.kind}`} title={KIND_ICON[l.kind]?.label}><Icon name={KIND_ICON[l.kind]?.icon ?? 'alert'} size={12} /></span>
              <span className="log-text">{l.text}</span>
              <span className="log-agent">{l.agentName}</span>
            </li>
          ))}
          {logs.length === 0 && <li className="empty-li">—</li>}
        </ul>
      </section>

      {pop && popAgent && (
        <Popover anchor={pop.rect} onClose={() => setPop(undefined)} className={pop.kind === 'avatar' ? 'avatar-pop' : 'menu-pop'}>
          {pop.kind === 'avatar' && (
            <>
              <button className={!popAgent.avatar ? 'avatar-opt on' : 'avatar-opt'} title="기본" onClick={() => update(popAgent.id, { avatar: null })}><Icon name="bot" size={18} /></button>
              {AVATAR_PRESETS.map((p) => (
                <button key={p} className={popAgent.avatar === p ? 'avatar-opt on' : 'avatar-opt'} onClick={() => update(popAgent.id, { avatar: p })}>
                  <span className="emoji">{p}</span>
                </button>
              ))}
            </>
          )}
          {pop.kind === 'model' && (
            <>
              {option(!popAgent.modelSetting, '기본', () => update(popAgent.id, { model: null }))}
              {MODEL_CHOICES.map((m) => option(popAgent.modelSetting === m, cap(m), () => update(popAgent.id, { model: m })))}
            </>
          )}
          {pop.kind === 'effort' && (
            <>
              {option(!popAgent.effortSetting, '기본', () => update(popAgent.id, { effort: null }))}
              {EFFORT_LEVELS.map((v) => option(popAgent.effortSetting === v, v, () => update(popAgent.id, { effort: v })))}
            </>
          )}
        </Popover>
      )}
      {detail && <LogDialog entry={detail} onClose={() => setDetail(undefined)} />}
    </aside>
  )
}
