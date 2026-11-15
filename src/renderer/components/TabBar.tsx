import type { AgentMeta } from '../../shared/types'
import { Icon } from './Icons'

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
}

const baseName = (rel: string): string => rel.slice(rel.lastIndexOf('/') + 1)

/** 탭 2줄: 위=열린 에이전트 대화, 아래=열린 파일 */
export function TabBar(p: Props) {
  const agentTabs = p.openAgents.map((id) => p.agents.find((a) => a.id === id)).filter((a): a is AgentMeta => !!a)
  return (
    <div className="tabs">
      <div className="tab-row">
        <span className="tab-kind" title="에이전트 대화"><Icon name="chat" /></span>
        {agentTabs.map((a) => {
          const cls = a.id === p.activeAgent ? (p.shown === 'chat' ? 'tab current' : 'tab selected') : 'tab'
          return (
            <div key={a.id} className={cls} title={a.name} onClick={() => p.onPickAgent(a.id)} onAuxClick={(e) => e.button === 1 && p.onCloseAgent(a.id)}>
              {a.status === 'running' ? <span className="tab-live" /> : <Icon name="bot" />}
              <span className="tab-label">{a.name}</span>
              <button className="icon-btn tab-close" title="닫기" aria-label="닫기" onClick={(e) => { e.stopPropagation(); p.onCloseAgent(a.id) }}><Icon name="close" size={12} /></button>
            </div>
          )
        })}
      </div>
      <div className="tab-row">
        <span className="tab-kind" title="파일"><Icon name="file" /></span>
        {p.openFiles.map((rel) => {
          const cls = rel === p.activeFile ? (p.shown === 'file' ? 'tab current' : 'tab selected') : 'tab'
          return (
            <div key={rel} className={cls} title={rel} onClick={() => p.onPickFile(rel)} onAuxClick={(e) => e.button === 1 && p.onCloseFile(rel)}>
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
