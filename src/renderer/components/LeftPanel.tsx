import { Fragment, useEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent, type PointerEvent } from 'react'
import { AVATAR_COLORS, EFFORT_LEVELS, MODEL_CHOICES, PROVIDER_LABEL, type ActivityEntry, type ActivityKind, type AgentMeta, type AgentPatch, type Provider, type Snapshot } from '../../shared/types'
import { actorKey, actorLabel } from '../../core/actor'
import { applyOrder, dragOrder } from '../../core/agentOrder'
import { claudeChoiceName, claudeModelName } from '../../core/modelName'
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

/** 모델 칩 표시: 둘 다 버전까지. Claude는 별칭의 실제 모델 id에서(Opus 5.5), Codex는 model/list의 표시 이름(모르면 id, 아직 목록이 없으면 '기본') */
function modelName(a: Pick<AgentMeta, 'provider' | 'model'>, snap: Pick<Snapshot, 'codexModels' | 'claudeModels'>, id: string): string {
  if (a.provider === 'claude') return claudeChoiceName(id, snap.claudeModels, a.model)
  return snap.codexModels.find((m) => m.id === id)?.name ?? (id || '기본')
}

/** 서브에이전트가 쓰는 모델 칩: 실행에서 확인한 모델 id를 같은 형식으로 */
function subModelName(a: Pick<AgentMeta, 'provider'>, snap: Pick<Snapshot, 'codexModels'>, model: string | undefined): string {
  if (!model) return '—'
  if (a.provider === 'codex') return snap.codexModels.find((m) => m.id === model)?.name ?? model
  return claudeModelName(model) ?? modelLabel(model, MODEL_CHOICES)
}

/** 추론 강도 선택지: Claude는 고정 목록, Codex는 지금 고른 모델이 지원하는 값 */
function effortChoices(a: AgentMeta, snap: Pick<Snapshot, 'codexModels'>): readonly string[] {
  if (a.provider === 'claude') return EFFORT_LEVELS
  return snap.codexModels.find((m) => m.id === a.modelSetting)?.efforts ?? []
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
  const [order, setOrder] = useState<string[]>() // 드래그 중/저장 반영 전의 표시 순서
  const [dragId, setDragId] = useState<string>()
  const rows = useRef(new Map<string, HTMLLIElement>())
  const justDragged = useRef(false)
  const savedIds = snap.agents.map((a) => a.id).join(',')
  useEffect(() => {
    if (!dragId && order?.join(',') === savedIds) setOrder(undefined)
  }, [savedIds, order, dragId])
  const agentList = order ? applyOrder(snap.agents, order) : snap.agents

  // 행 본문을 끌어 순서를 바꾼다. 버튼·입력 위에서 시작한 누르기는 제외하고, 4px 넘게 움직여야 끌기로 본다.
  // 순서가 바뀌면 DOM 노드가 이동하므로 이동/종료는 window에서 받는다.
  const dragStart = (e: PointerEvent<HTMLElement>, id: string): void => {
    if (e.button !== 0 || (e.target as HTMLElement).closest('button, input')) return
    const startY = e.clientY
    let current = snap.agents.map((a) => a.id)
    let dragging = false
    const move = (ev: globalThis.PointerEvent): void => {
      if (!dragging) {
        if (Math.abs(ev.clientY - startY) < 4) return
        dragging = true
        setDragId(id)
        setOrder(current)
      }
      const mids = new Map<string, number>()
      for (const o of current) {
        const r = rows.current.get(o)?.getBoundingClientRect()
        if (r) mids.set(o, r.top + r.height / 2)
      }
      const next = dragOrder(current, id, mids, ev.clientY)
      if (next.join(',') !== current.join(',')) {
        current = next
        setOrder(next)
      }
    }
    const up = (): void => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', up)
      if (!dragging) return
      justDragged.current = true
      setTimeout(() => { justDragged.current = false })
      setDragId(undefined)
      if (current.join(',') !== savedIds) run(api.reorderAgents(current).catch((e) => { setOrder(undefined); throw e }))
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', up)
  }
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
          {(['claude', 'codex'] as const).map((p) => (
            <button key={p} className={`primary create ${p}`} disabled={!hasProject} title={`${PROVIDER_LABEL[p]} 에이전트 생성`} onClick={() => create(p)}>
              <ProviderIcon provider={p} size={15} />{PROVIDER_LABEL[p]}
            </button>
          ))}
        </div>
        <ul className="agent-list">
          {agentList.map((a: AgentMeta) => (
            <Fragment key={a.id}>
            <li
              ref={(el) => { if (el) rows.current.set(a.id, el); else rows.current.delete(a.id) }}
              className={`agent ${a.provider}${a.id === selectedId ? ' selected' : ''}${a.id === dragId ? ' dragging' : ''}`}
              onPointerDown={(e) => dragStart(e, a.id)}
              onClick={() => { if (!justDragged.current) onSelect(a.id) }}
            >
              <button className="agent-avatar pick" data-pop-trigger title="배지 색" aria-label="배지 색" onClick={(e) => open(e, 'color', a.id)}><Initials name={a.name} /></button>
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
                    <ProviderMark provider={a.provider} size={13} />{a.name}
                  </span>
                )}
                <span className="agent-meta">
                  <button className="chip" data-pop-trigger title="모델 (다음 실행부터 적용)" onClick={(e) => open(e, 'model', a.id)}>
                    {modelName(a, snap, a.modelSetting)}<Icon name="down" size={10} />
                  </button>
                  <button className="chip" data-pop-trigger title="추론 강도 (다음 실행부터 적용)" onClick={(e) => open(e, 'effort', a.id)}>
                    {a.effortSetting || '기본'}<Icon name="down" size={10} />
                  </button>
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
            {(() => { const rows = subagentTree(a.subagents); return rows.map(({ sub: s, depth }, i) => { const d = Math.min(depth, 4); return (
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
                    <span className="chip ro" title="모델">{subModelName(a, snap, s.model)}</span>
                    <span className="chip ro" title="추론 강도">{s.effort ?? '—'}</span>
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
            <span className="color-preview"><Initials name={popAgent.name} /></span>
            <button disabled={!popAgent.avatarFg && !popAgent.avatarBg} onClick={() => run(api.updateAgent(popAgent.id, { avatarFg: null, avatarBg: null }))}>기본값</button>
          </div>
        </Popover>
      )}
      {pop && popAgent && pop.kind !== 'color' && (
        <Popover anchor={pop.rect} onClose={() => setPop(undefined)} className="menu-pop">
          {pop.kind === 'model' && (
            <>
              {popAgent.provider === 'codex'
                ? snap.codexModels.map((m) => option(popAgent.modelSetting === m.id, m.name, () => update(popAgent.id, { model: m.id })))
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
