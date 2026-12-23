import { Fragment, useMemo, useState, type CSSProperties, type MouseEvent } from 'react'
import { AVATAR_COLORS, EFFORT_LEVELS, MODEL_CHOICES, PROVIDERS, PROVIDER_LABEL, type ActivityEntry, type ActivityKind, type AgentMeta, type AgentPatch, type Provider, type Snapshot } from '../../shared/types'
import { actorKey, actorLabel } from '../../core/actor'
import { applyOrder } from '../../core/agentOrder'
import { useDragReorder } from '../useDragReorder'
import { claudeChoiceName, claudeModelName, codexModelName } from '../../core/modelName'
import { splitAgyModel } from '../../core/antigravityModels'
import { activeFilterCount, EMPTY_LOG_FILTER, filterLogs, formatTime, LOG_KINDS, logActorOptions, logText, hasLaterSibling, modelLabel, pickedSwatch, statusView, subagentName, subagentTree, type LogFilter } from '../format'
import { LogDialog, useDialogs } from './Dialogs'
import { Icon, ProviderIcon } from './Icons'
import { Initials, ProviderMark } from './Initials'
import { Popover } from './Popover'

interface Props {
  snap: Snapshot
  selectedId: string | undefined
  onSelect(id: string): void
}

type LogCol = 'time' | 'kind' | 'agent'
type Pop = { kind: 'model' | 'effort' | 'filter' | 'color'; id: string; rect: DOMRect } // filter의 id는 LogCol

/** datetime-local 입력값(로컬 시각) <-> ms epoch */
const toMs = (v: string): number | undefined => (v ? new Date(v).getTime() : undefined)
const toInput = (ms: number | undefined): string => {
  if (ms === undefined) return ''
  const d = new Date(ms - new Date(ms).getTimezoneOffset() * 60_000)
  return d.toISOString().slice(0, 16)
}

const KIND_ICON = Object.fromEntries(LOG_KINDS.map((k) => [k.kind, k])) as Record<ActivityKind, (typeof LOG_KINDS)[number]>
const cap = (s: string): string => s[0].toUpperCase() + s.slice(1)

/** 모델 칩 표시: 둘 다 버전까지. Claude는 별칭의 실제 모델 id에서(Opus 5.5), Codex·Antigravity는 목록의 표시 이름(모르면 id. 목록이 없으면 Codex는 '기본', Antigravity는 빈 문자열로 칩을 숨긴다) */
function modelName(a: Pick<AgentMeta, 'provider' | 'model'>, snap: Pick<Snapshot, 'codexModels' | 'claudeModels' | 'antigravityModels'>, id: string): string {
  if (a.provider === 'claude') return claudeChoiceName(id, snap.claudeModels, a.model)
  if (a.provider === 'antigravity') return snap.antigravityModels.find((m) => m.id === id)?.name ?? id
  return snap.codexModels.find((m) => m.id === id)?.name ?? codexModelName(id) ?? (id || '기본')
}

/** 서브에이전트가 쓰는 모델 칩: 실행에서 확인한 모델 id를 같은 형식으로(아직 모르면 빈 문자열로 칩을 숨긴다) */
function subModelName(a: Pick<AgentMeta, 'provider'>, snap: Pick<Snapshot, 'codexModels' | 'antigravityModels'>, model: string | undefined): string {
  if (!model) return ''
  if (a.provider === 'antigravity') {
    const family = splitAgyModel(model, snap.antigravityModels).model
    return snap.antigravityModels.find((m) => m.id === family)?.name ?? family
  }
  if (a.provider === 'codex') return snap.codexModels.find((m) => m.id === model)?.name ?? codexModelName(model) ?? model
  return claudeModelName(model) ?? modelLabel(model, MODEL_CHOICES)
}

/** 추론 강도 선택지: Claude는 고정 목록, Codex·Antigravity는 지금 고른 모델이 지원하는 값 */
function effortChoices(a: AgentMeta, snap: Pick<Snapshot, 'codexModels' | 'antigravityModels'>): readonly string[] {
  if (a.provider === 'claude') return EFFORT_LEVELS
  const models = a.provider === 'antigravity' ? snap.antigravityModels : snap.codexModels
  return models.find((m) => m.id === a.modelSetting)?.efforts ?? []
}

export function LeftPanel({ snap, selectedId, onSelect }: Props) {
  const api = window.api
  const [editingId, setEditingId] = useState<string>()
  const [editName, setEditName] = useState('')
  const [pop, setPop] = useState<Pop>()
  const [filter, setFilter] = useState<LogFilter>(EMPTY_LOG_FILTER) // 비어 있는 조건은 전체 표시
  const [detail, setDetail] = useState<ActivityEntry>()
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

  const open = (e: MouseEvent<HTMLElement>, kind: Pop['kind'], id: string): void => {
    e.stopPropagation()
    const rect = e.currentTarget.getBoundingClientRect()
    setPop((p) => (p && p.kind === kind && p.id === id ? undefined : { kind, id, rect })) // 다시 누르면 닫는다
  }
  const update = (id: string, patch: AgentPatch): void => {
    setPop(undefined)
    run(api.updateAgent(id, patch))
  }
  const toggle = <T,>(list: T[], v: T): T[] => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v])
  const logs = useMemo(() => filterLogs([...snap.logs].reverse(), filter), [snap.logs, filter])
  const logActors = useMemo(() => logActorOptions(snap.agents, snap.logs), [snap.agents, snap.logs])
  const filterCount = activeFilterCount(filter)
  const colActive: Record<LogCol, boolean> = { time: filter.from !== undefined || filter.to !== undefined, kind: filter.kinds.length > 0, agent: filter.agents.length > 0 }
  const colHead = (col: LogCol, label: string, cls: string) => (
    <span className={`log-col ${cls}`}>
      {label}
      <button
        className={colActive[col] ? 'icon-btn kind on' : 'icon-btn kind'}
        data-pop-trigger
        title={`${label} 필터`}
        aria-label={`${label} 필터`}
        aria-pressed={pop?.kind === 'filter' && pop.id === col}
        onClick={(e) => open(e, 'filter', col)}
      >
        <Icon name="filter" size={11} />
      </button>
    </span>
  )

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
              <button className="agent-avatar pick" data-pop-trigger title="배지 색" aria-label="배지 색" onClick={(e) => open(e, 'color', a.id)}><Initials name={a.name} colors={{ fg: a.avatarFg, bg: a.avatarBg }} /></button>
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
                      <button className="chip model" data-pop-trigger title={`모델: ${label} (다음 실행부터 적용)`} onClick={(e) => open(e, 'model', a.id)}>
                        <span>{label}</span><Icon name="down" size={10} />
                      </button>
                    ) : null
                  })()}
                  {effortChoices(a, snap).length > 0 ? (
                    (a.effortSetting || a.provider !== 'antigravity') && (
                      <button className="chip" data-pop-trigger title="추론 강도 (다음 실행부터 적용)" onClick={(e) => open(e, 'effort', a.id)}>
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
              const model = subModelName(a, snap, s.model)
              const effort = s.effort ?? (a.provider === 'antigravity' && s.model ? splitAgyModel(s.model, snap.antigravityModels).effort : undefined)
              return (
              <li key={s.id} className={`agent sub ${a.provider}${s.id === selectedId ? ' selected' : ''}${a.id === dragId ? ' dragging' : ''}`} style={{ marginLeft: d * 20 + 22 }} title={s.type ? `${s.description} (${s.type})` : s.description} onClick={() => onSelect(s.id)}>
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
                  <span className="agent-name"><ProviderMark provider={a.provider} size={13} />{subagentName(s)}</span>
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
      <section className="log">
        <h3>
          로그
          {filterCount > 0 && (
            <span className="log-filter">
              <button className="icon-btn kind" title="필터 해제" aria-label="필터 해제" onClick={() => setFilter(EMPTY_LOG_FILTER)}><Icon name="close" size={12} /></button>
            </span>
          )}
        </h3>
        <div className="log-head">
          {colHead('time', '시각', 'c-time')}
          {colHead('kind', '내용', 'c-kind')}
          {colHead('agent', '에이전트', 'c-agent')}
        </div>
        <ul className="log-list">
          {logs.map((l) => (
            <li key={l.id} className="log-item" onClick={() => setDetail(l)}>
              <span className="log-time">{formatTime(l.ts)}</span>
              <span className={`log-kind ${l.kind}`} title={KIND_ICON[l.kind]?.label}><Icon name={KIND_ICON[l.kind]?.icon ?? 'alert'} size={12} /></span>
              <span className="log-text" title={l.text}>{logText(l)}</span>
              <span className="log-agent" title={actorLabel(l)}><Initials name={l.sub ?? l.agentName} colorOf={l.agentName} /></span>
            </li>
          ))}
        </ul>
      </section>

      {pop?.kind === 'filter' && (
        <Popover anchor={pop.rect} onClose={() => setPop(undefined)} className="filter-pop">
          {pop.id === 'time' && (
            <div className="filter-sec">
              <span className="filter-title"><Icon name="clock" size={12} />시각</span>
              <div className="filter-range">
                <input type="datetime-local" aria-label="시작" title="시작" value={toInput(filter.from)} max={toInput(filter.to)} onChange={(e) => setFilter((f) => ({ ...f, from: toMs(e.target.value) }))} />
                <span>~</span>
                <input type="datetime-local" aria-label="종료" title="종료" value={toInput(filter.to)} min={toInput(filter.from)} onChange={(e) => setFilter((f) => ({ ...f, to: toMs(e.target.value) }))} />
              </div>
            </div>
          )}
          {pop.id === 'kind' && (
            <div className="filter-sec">
              <span className="filter-title"><Icon name="alert" size={12} />내용</span>
              <div className="filter-grid">
                {LOG_KINDS.map((k) => (
                  <button key={k.kind} className={filter.kinds.includes(k.kind) ? 'filter-opt on' : 'filter-opt'} aria-pressed={filter.kinds.includes(k.kind)} onClick={() => setFilter((f) => ({ ...f, kinds: toggle(f.kinds, k.kind) }))}>
                    <span className={k.kind}><Icon name={k.icon} size={12} /></span>{k.label}
                  </button>
                ))}
              </div>
            </div>
          )}
          {pop.id === 'agent' && (
            <div className="filter-sec">
              <span className="filter-title"><Icon name="bot" size={12} />에이전트</span>
              <div className="filter-grid">
                {logActors.map((a) => {
                  const key = actorKey(a)
                  return (
                    <button key={key} className={`filter-opt${filter.agents.includes(key) ? ' on' : ''}${a.sub === undefined ? '' : ' sub'}`} aria-pressed={filter.agents.includes(key)} title={actorLabel(a)} onClick={() => setFilter((f) => ({ ...f, agents: toggle(f.agents, key) }))}>
                      <Initials name={a.sub ?? a.agentName} colorOf={a.agentName} /><ProviderMark name={a.agentName} /><span className="ellipsis">{actorLabel(a)}</span>
                    </button>
                  )
                })}
                {logActors.length === 0 && <span className="filter-empty">—</span>}
              </div>
            </div>
          )}
        </Popover>
      )}
      {pop?.kind === 'color' && popAgent && (
        <Popover anchor={pop.rect} onClose={() => setPop(undefined)} className="color-pop">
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
        <Popover anchor={pop.rect} onClose={() => setPop(undefined)} className="menu-pop">
          {pop.kind === 'model' && (
            <>
              {popAgent.provider === 'codex' || popAgent.provider === 'antigravity'
                ? (popAgent.provider === 'codex' ? snap.codexModels : snap.antigravityModels).map((m) => option(popAgent.modelSetting === m.id, m.name, () => update(popAgent.id, { model: m.id })))
                : MODEL_CHOICES.map((m) => option(popAgent.modelSetting === m, modelName(popAgent, snap, m), () => update(popAgent.id, { model: m })))}
            </>
          )}
          {pop.kind === 'effort' && (
            <>
              {effortChoices(popAgent, snap).map((v) => option(popAgent.effortSetting === v, v, () => update(popAgent.id, { effort: v })))}
            </>
          )}
        </Popover>
      )}
      {detail && <LogDialog entry={detail} onClose={() => setDetail(undefined)} />}
    </aside>
  )
}
