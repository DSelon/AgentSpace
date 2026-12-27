import { useEffect, useRef, useState, type PointerEvent } from 'react'
import type { AgentMeta } from '../../shared/types'
import { Icon } from './Icons'
import { ProviderMark } from './Initials'
import { statusView } from '../format'
import { wheelToScrollLeft } from '../tabWheel'

export type Row = 'chat' | 'file'

interface Props {
  agents: AgentMeta[]
  openAgents: string[]
  activeAgent: string | undefined
  openFiles: string[]
  activeFile: string | undefined
  /** 아래 창에 표시 중인 줄 */
  shown: Row | undefined
  dirty: Record<string, boolean>
  onPickAgent(id: string): void
  onCloseAgent(id: string): void
  onPickFile(rel: string): void
  onCloseFile(rel: string): void
  onReorderAgents(ids: string[]): void
  onReorderFiles(rels: string[]): void
}

const baseName = (rel: string): string => rel.slice(rel.lastIndexOf('/') + 1)

/** 탭 2줄: 위=열린 에이전트 대화, 아래=열린 파일 */
export function TabBar(p: Props) {
  const [dragKey, setDragKey] = useState<string>()
  const tabsRef = useRef<HTMLDivElement>(null)

  // 탭이 넘칠 때 줄 위의 마우스 휠(세로)을 좌우 스크롤로 바꾼다. preventDefault가 필요해 passive가 아닌 직접 리스너를 쓴다.
  useEffect(() => {
    const el = tabsRef.current
    if (!el) return
    const onWheel = (e: WheelEvent): void => {
      const row = (e.target as HTMLElement).closest<HTMLElement>('.tab-row')
      if (!row) return
      const next = wheelToScrollLeft(row, e)
      if (next === undefined) return
      e.preventDefault()
      row.scrollLeft = next
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [])

  // 순서가 바뀌면 DOM 노드가 이동해 포인터 캡처가 풀리므로, 이동/종료는 window에서 받는다. 자기 줄의 탭만 기준으로 삼는다.
  const startDrag = (e: PointerEvent<HTMLElement>, key: string, keys: string[], onReorder: (keys: string[]) => void): void => {
    if (e.button !== 0 || (e.target as HTMLElement).closest('.tab-close')) return
    const row = e.currentTarget.parentElement
    if (!row) return
    const startX = e.clientX
    let current = keys
    let dragging = false
    const move = (ev: globalThis.PointerEvent): void => {
      if (!dragging) {
        if (Math.abs(ev.clientX - startX) < 5) return
        dragging = true
        setDragKey(key)
      }
      const tabs = Array.from(row.querySelectorAll<HTMLElement>('[data-tab]'))
      const others = current.filter((k) => k !== key)
      const target = others.filter((o) => {
        const r = tabs.find((t) => t.dataset['tab'] === o)?.getBoundingClientRect()
        return r && ev.clientX > r.left + r.width / 2
      }).length
      const next = [...others.slice(0, target), key, ...others.slice(target)]
      if (next.join('|') !== current.join('|')) {
        current = next
        onReorder(next)
      }
    }
    const up = (): void => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', up)
      if (!dragging) return
      setDragKey(undefined)
      // 드래그를 놓을 때 뒤따르는 click(탭 선택)은 막는다
      const block = (ev: Event): void => ev.stopPropagation()
      window.addEventListener('click', block, { capture: true, once: true })
      setTimeout(() => window.removeEventListener('click', block, { capture: true }), 0)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', up)
  }

  const agentTabs = p.openAgents.map((id) => p.agents.find((a) => a.id === id)).filter((a): a is AgentMeta => !!a)
  return (
    <div className="tabs" ref={tabsRef}>
      <div className="tab-row">
        <span className="tab-kind" title="에이전트 대화"><Icon name="chat" /></span>
        {agentTabs.map((a) => {
          const cls = (a.id === p.activeAgent ? (p.shown === 'chat' ? 'tab current' : 'tab') : 'tab') + (dragKey === a.id ? ' dragging' : '')
          return (
            <div key={a.id} data-tab={a.id} className={cls} title={a.name} onPointerDown={(e) => startDrag(e, a.id, p.openAgents, p.onReorderAgents)} onClick={() => p.onPickAgent(a.id)} onAuxClick={(e) => e.button === 1 && p.onCloseAgent(a.id)}>
              {(() => { const s = statusView(a.status, a.awaiting); return <span className={`tab-status ${s.tone}`} title={s.label} /> })()}
              <ProviderMark provider={a.provider} />
              <span className="tab-label">{a.name}</span>
              <button className="icon-btn tab-close" title="닫기" aria-label="닫기" onClick={(e) => { e.stopPropagation(); p.onCloseAgent(a.id) }}><Icon name="close" size={12} /></button>
            </div>
          )
        })}
      </div>
      <div className="tab-row">
        <span className="tab-kind" title="파일"><Icon name="file" /></span>
        {p.openFiles.map((rel) => {
          const cls = (rel === p.activeFile ? (p.shown === 'file' ? 'tab current' : 'tab') : 'tab') + (dragKey === rel ? ' dragging' : '')
          return (
            <div key={rel} data-tab={rel} className={cls} title={rel} onPointerDown={(e) => startDrag(e, rel, p.openFiles, p.onReorderFiles)} onClick={() => p.onPickFile(rel)} onAuxClick={(e) => e.button === 1 && p.onCloseFile(rel)}>
              <Icon name="file" />
              <span className="tab-label">{baseName(rel)}</span>
              {p.dirty[rel] && <span className="tab-dot" title="저장하지 않음" />}
              <button className="icon-btn tab-close" title="닫기" aria-label="닫기" onClick={(e) => { e.stopPropagation(); p.onCloseFile(rel) }}><Icon name="close" size={12} /></button>
            </div>
          )
        })}
      </div>
    </div>
  )
}
