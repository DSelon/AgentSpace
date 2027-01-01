import { useMemo, useState } from 'react'
import { actorKey, actorLabel } from '../../../core/actor'
import type { ActivityEntry, ActivityKind, Snapshot } from '../../../shared/types'
import { formatTime } from '../../format'
import { activeFilterCount, EMPTY_LOG_FILTER, filterLogs, LOG_KINDS, logActorOptions, logText, withCurrentNames, type LogFilter } from '../../logs'
import { Modal } from '../Dialogs'
import { Icon } from '../Icons'
import { Initials, ProviderMark } from '../Initials'
import { Popover } from '../Popover'
import type { PopState } from './popState'

type LogCol = 'time' | 'kind' | 'agent'

/** datetime-local 입력값(로컬 시각) <-> ms epoch */
const toMs = (v: string): number | undefined => (v ? new Date(v).getTime() : undefined)
const toInput = (ms: number | undefined): string => {
  if (ms === undefined) return ''
  const d = new Date(ms - new Date(ms).getTimezoneOffset() * 60_000)
  return d.toISOString().slice(0, 16)
}

const KIND_ICON = Object.fromEntries(LOG_KINDS.map((k) => [k.kind, k])) as Record<ActivityKind, (typeof LOG_KINDS)[number]>

/** 로그 한 줄의 전체 내용 */
function LogDialog({ entry, onClose }: { entry: ActivityEntry; onClose(): void }) {
  const kind = LOG_KINDS.find((k) => k.kind === entry.kind)
  return (
    <Modal title="로그" onClose={onClose}>
      <div className="detail">
        <span className={`detail-icon ${entry.kind}`}><Icon name={kind?.icon ?? 'alert'} size={18} /></span>
        <p className="detail-text">{entry.text}</p>
      </div>
      <div className="detail-meta">
        <span><Icon name="clock" />{new Date(entry.ts).toLocaleString()}</span>
        <span><Initials name={entry.sub ?? entry.agentName} colorOf={entry} /><ProviderMark actor={entry} provider={entry.provider} size={13} />{actorLabel(entry)}</span>
      </div>
    </Modal>
  )
}

/** 활동 로그: 열마다 필터, 누르면 상세 창 */
export function LogPanel({ snap, pops }: { snap: Snapshot; pops: PopState }) {
  const { pop } = pops
  const [filter, setFilter] = useState<LogFilter>(EMPTY_LOG_FILTER) // 비어 있는 조건은 전체 표시
  const [detail, setDetail] = useState<ActivityEntry>()
  const toggle = <T,>(list: T[], v: T, key: (x: T) => unknown = (x) => x): T[] => (list.some((x) => key(x) === key(v)) ? list.filter((x) => key(x) !== key(v)) : [...list, v])
  const logs = useMemo(() => filterLogs([...snap.logs].reverse(), { ...filter, agents: withCurrentNames(filter.agents, snap.agents) }), [snap.logs, snap.agents, filter])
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
        onClick={(e) => pops.open(e, 'filter', col)}
      >
        <Icon name="filter" size={11} />
      </button>
    </span>
  )

  return (
    <>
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
              <span className="log-agent" title={actorLabel(l)}><Initials name={l.sub ?? l.agentName} colorOf={l} /></span>
            </li>
          ))}
        </ul>
      </section>
      {pop?.kind === 'filter' && (
        <Popover anchor={pop.rect} onClose={pops.close} className="filter-pop">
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
                  const on = filter.agents.some((x) => actorKey(x) === key)
                  return (
                    <button key={key} className={`filter-opt${on ? ' on' : ''}${a.sub === undefined ? '' : ' sub'}`} aria-pressed={on} title={actorLabel(a)} onClick={() => setFilter((f) => ({ ...f, agents: toggle(f.agents, a, actorKey) }))}>
                      <Initials name={a.sub ?? a.agentName} colorOf={a} /><ProviderMark actor={a} /><span className="ellipsis">{actorLabel(a)}</span>
                    </button>
                  )
                })}
                {logActors.length === 0 && <span className="filter-empty">—</span>}
              </div>
            </div>
          )}
        </Popover>
      )}
      {detail && <LogDialog entry={detail} onClose={() => setDetail(undefined)} />}
    </>
  )
}
