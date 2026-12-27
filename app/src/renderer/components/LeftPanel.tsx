import { useState } from 'react'
import type { Snapshot } from '../../shared/types'
import { AgentList } from './left/AgentList'
import { LogPanel } from './left/LogPanel'
import type { Pop, PopState } from './left/popState'

interface Props {
  snap: Snapshot
  selectedId: string | undefined
  onSelect(id: string): void
}

/** 왼쪽 패널: 에이전트 목록과 활동 로그 */
export function LeftPanel({ snap, selectedId, onSelect }: Props) {
  const [pop, setPop] = useState<Pop>()
  const pops: PopState = {
    pop,
    open: (e, kind, id) => {
      e.stopPropagation()
      const rect = e.currentTarget.getBoundingClientRect()
      setPop((p) => (p && p.kind === kind && p.id === id ? undefined : { kind, id, rect }))
    },
    close: () => setPop(undefined)
  }
  return (
    <aside className="left">
      <AgentList snap={snap} selectedId={selectedId} onSelect={onSelect} pops={pops} />
      <LogPanel snap={snap} pops={pops} />
    </aside>
  )
}
