import { Fragment, useState, type CSSProperties } from 'react'
import { applyOrder } from '../../../core/agentOrder'
import { PROVIDERS, PROVIDER_LABEL } from '../../../shared/providers'
import { AVATAR_COLORS, type AgentMeta, type AgentPatch, type Provider, type Snapshot } from '../../../shared/types'
import { hasLaterSibling, pickedSwatch, statusView, subagentName, subagentTree } from '../../format'
import { useDragReorder } from '../../useDragReorder'
import { useDialogs } from '../Dialogs'
import { Icon, ProviderIcon } from '../Icons'
import { Initials, ProviderMark } from '../Initials'
import { Popover } from '../Popover'
import { effortChoices, modelChoices, modelName, subEffort, subModelName } from './agentModels'
import type { PopState } from './popState'

interface Props {
  snap: Snapshot
  selectedId: string | undefined
  onSelect(id: string): void
  pops: PopState
}

/** 에이전트 목록: 생성 버튼, 에이전트·서브에이전트 행(끌어서 순서 변경), 모델·추론 강도·배지 색 팝업 */
export function AgentList({ snap, selectedId, onSelect, pops }: Props) {
  const api = window.api
  const [editingId, setEditingId] = useState<string>()
  const [editName, setEditName] = useState('')
  const { pop } = pops
  const { notify } = useDialogs()
  const run = (p: Promise<unknown>): void => void p.catch((e: Error) => notify(e.message))
  const hasProject = !!snap.currentProject
  const drag = useDragReorder(snap.agents.map((a) => a.id), (ids) => api.reorderAgents(ids), (e) => notify(e.message))
  const { dragId } = drag
  const agentList = drag.order ? applyOrder(snap.agents, drag.order) : snap.agents
  const popAgent = pop && pop.kind !== 'filter' ? snap.agents.find((a) => a.id === pop.id) : undefined

  const create = (provider: Provider): void => {
    void api
      .createAgent('', provider)
      .then(onSelect)
      .catch((e: Error) => notify(e.message))
  }

  const commitRename = (id: string): void => {
    setEditingId(undefined)
    if (editName.trim()) run(api.renameAgent(id, editName))
  }

  const update = (id: string, patch: AgentPatch): void => {
    pops.close()
    run(api.updateAgent(id, patch))
  }
  const option = (on: boolean, label: string, onPick: () => void) => (
    <button key={label} className={on ? 'opt on' : 'opt'} onClick={onPick}>
      <span>{label}</span>
      {on && <Icon name="check" size={12} />}
    </button>
  )

  return (
    <>
      <section className="agents">
        <h3>에이전트 <span className="count">{snap.agents.length}</span></h3>
        <div className="row create-row">
          {PROVIDERS.map((p) => (
            <button key={p} className={`primary create ${p}${p === 'antigravity' && !snap.agyInstalled ? ' needs-install' : ''}`} disabled={!hasProject} title={p === 'antigravity' && !snap.agyInstalled ? 'Antigravity 설치 필요' : `${PROVIDER_LABEL[p]} 에이전트 생성`} aria-label={p === 'antigravity' && !snap.agyInstalled ? 'Antigravity 설치 필요' : `${PROVIDER_LABEL[p]} 에이전트 생성`} onClick={() => create(p)}>
              <ProviderIcon provider={p} size={15} /><span className="create-label">{PROVIDER_LABEL[p]}</span>
              {p === 'antigravity' && !snap.agyInstalled && <Icon name="alert" size={12} className="install-flag" />}
            </button>
          ))}
        </div>
        <ul className="agent-list">
          {agentList.map((a: AgentMeta) => (
            <Fragment key={a.id}>
            <li
              ref={drag.rowRef(a.id)}
              className={`agent ${a.provider}${a.id === selectedId ? ' selected' : ''}${a.id === dragId ? ' dragging' : ''}`}
              onPointerDown={(e) => drag.start(e, a.id)}
              onClick={() => { if (!drag.wasDragged()) onSelect(a.id) }}
            >
              <button className="agent-avatar pick" data-pop-trigger title="배지 색" aria-label="배지 색" onClick={(e) => pops.open(e, 'color', a.id)}><Initials name={a.name} colors={{ fg: a.avatarFg, bg: a.avatarBg }} /></button>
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
                  <span className="agent-name" onDoubleClick={() => { setEditingId(a.id); setEditName(a.name) }} title={`${a.name} (더블클릭으로 이름 변경)`}>
                    <ProviderMark provider={a.provider} size={13} />{a.name}
                  </span>
                )}
                <span className="agent-meta">
                  {(() => {
                    const label = modelName(a, snap, a.modelSetting)
                    return label ? (
                      <button className="chip model" data-pop-trigger title={`모델: ${label} (다음 실행부터 적용)`} onClick={(e) => pops.open(e, 'model', a.id)}>
                        <span>{label}</span><Icon name="down" size={10} />
                      </button>
                    ) : null
                  })()}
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
              <span className={`status ${statusView(a.status, a.awaiting).tone}`}>{statusView(a.status, a.awaiting).label}</span>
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
            {(() => { const rows = subagentTree(a.subagents); return rows.map(({ sub: s, depth }, i) => { const d = Math.min(depth, 4)
              const provider = s.provider ?? a.provider
              const model = subModelName({ provider }, snap, s.model)
              const effort = subEffort({ provider }, snap, s)
              return (
              <li key={s.id} className={`agent sub ${provider}${s.id === selectedId ? ' selected' : ''}${a.id === dragId ? ' dragging' : ''}`} style={{ marginLeft: d * 20 + 22 }} title={s.type ? `${s.description} (${s.type})` : s.description} onClick={() => onSelect(s.id)}>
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
                <span className={`status ${statusView(s.status === 'running' ? 'running' : 'idle').tone}`}>{statusView(s.status === 'running' ? 'running' : 'idle').label}</span>
                <span className="icon-btn ghost sub-gap" aria-hidden />
              </li>
            ) }) })()}
            </Fragment>
          ))}
          {snap.agents.length === 0 && <li className="empty-li"><Icon name="bot" size={22} /></li>}
        </ul>
      </section>
      {pop?.kind === 'color' && popAgent && (
        <Popover anchor={pop.rect} onClose={pops.close} className="color-pop">
          {([['avatarFg', '글자색', 'pc'], ['avatarBg', '배경색', 'pb']] as const).map(([key, label, prefix]) => {
            const picked = pickedSwatch(key === 'avatarFg' ? popAgent.avatarFg : popAgent.avatarBg)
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
                    onClick={() => run(api.updateAgent(popAgent.id, { [key]: null }))}
                  />
                  {AVATAR_COLORS.map((c) => (
                    <button
                      key={c}
                      className={`swatch ${kind}${picked === c ? ' on' : ''}`}
                      style={{ '--sw': `var(--${prefix}-${c})` } as CSSProperties}
                      title={c}
                      aria-label={`${label} ${c}`}
                      aria-pressed={picked === c}
                      onClick={() => run(api.updateAgent(popAgent.id, { [key]: c }))}
                    />
                  ))}
                </div>
              </div>
            )
          })}
          <div className="color-foot">
            <span className="color-preview"><Initials name={popAgent.name} colors={{ fg: popAgent.avatarFg, bg: popAgent.avatarBg }} /></span>
            <button disabled={!popAgent.avatarFg && !popAgent.avatarBg} onClick={() => run(api.updateAgent(popAgent.id, { avatarFg: null, avatarBg: null }))}>기본값</button>
          </div>
        </Popover>
      )}
      {pop && popAgent && pop.kind !== 'color' && (pop.kind !== 'effort' || effortChoices(popAgent, snap).length > 0) && (
        <Popover anchor={pop.rect} onClose={pops.close} className="menu-pop">
          {pop.kind === 'model'
            ? modelChoices(popAgent, snap).map((m) => option(popAgent.modelSetting === m.id, m.name, () => update(popAgent.id, { model: m.id })))
            : effortChoices(popAgent, snap).map((v) => option(popAgent.effortSetting === v, v, () => update(popAgent.id, { effort: v })))}
        </Popover>
      )}
    </>
  )
}
