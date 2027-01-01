import { Fragment } from 'react'
import { applyOrder } from '../../../core/agentOrder'
import { PROVIDERS, PROVIDER_LABEL } from '../../../shared/providers'
import type { AgentMeta, AgentPatch, Provider, Snapshot } from '../../../shared/types'
import { useDragReorder } from '../../useDragReorder'
import { useDialogs } from '../Dialogs'
import { Icon, ProviderIcon } from '../Icons'
import { Popover } from '../Popover'
import { AgentRow } from './AgentRow'
import { effortChoices, modelChoices } from './agentModels'
import { ColorPopover } from './ColorPopover'
import type { PopState } from './popState'
import { SubagentRows } from './SubagentRows'

interface Props {
  snap: Snapshot
  selectedId: string | undefined
  onSelect(id: string): void
  pops: PopState
}

/** 에이전트 목록: 생성 버튼, 에이전트·서브에이전트 행(끌어서 순서 변경), 모델·추론 강도·배지 색 팝업 */
export function AgentList({ snap, selectedId, onSelect, pops }: Props) {
  const api = window.api
  const { pop } = pops
  const { notify } = useDialogs()
  const run = (p: Promise<unknown>): void => void p.catch((e: Error) => notify(e.message))
  const hasProject = !!snap.currentProject
  const drag = useDragReorder(snap.agents.map((a) => a.id), (ids) => api.reorderAgents(ids), (e) => notify(e.message))
  const agentList = drag.order ? applyOrder(snap.agents, drag.order) : snap.agents
  const popAgent = pop && pop.kind !== 'filter' ? snap.agents.find((a) => a.id === pop.id) : undefined

  const create = (provider: Provider): void => {
    void api
      .createAgent('', provider)
      .then(onSelect)
      .catch((e: Error) => notify(e.message))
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
              <AgentRow agent={a} snap={snap} selected={a.id === selectedId} onSelect={onSelect} pops={pops} drag={drag} />
              <SubagentRows agent={a} snap={snap} selectedId={selectedId} dragging={a.id === drag.dragId} onSelect={onSelect} />
            </Fragment>
          ))}
          {snap.agents.length === 0 && <li className="empty-li"><Icon name="bot" size={22} /></li>}
        </ul>
      </section>
      {pop?.kind === 'color' && popAgent && <ColorPopover agent={popAgent} anchor={pop.rect} onClose={pops.close} />}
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
