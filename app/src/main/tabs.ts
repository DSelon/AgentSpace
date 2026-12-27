import type { TabState } from '../shared/types'

/** 저장된 탭에서 사라진 에이전트·파일과 중복을 빼고, 활성 탭이 목록에 없으면 비운다 */
export function restoreTabs(saved: TabState, aliveAgents: Set<string>, fileExists: (rel: string) => boolean): TabState {
  const agents = [...new Set(saved.agents)].filter((id) => aliveAgents.has(id))
  const files = [...new Set(saved.files)].filter(fileExists)
  return {
    agents,
    activeAgent: saved.activeAgent && agents.includes(saved.activeAgent) ? saved.activeAgent : undefined,
    files,
    activeFile: saved.activeFile && files.includes(saved.activeFile) ? saved.activeFile : undefined,
    row: saved.row
  }
}
