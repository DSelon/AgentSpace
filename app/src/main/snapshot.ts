import type { Snapshot } from '../shared/types'
import { isAgyInstalled } from './antigravity/agyPath'
import type { AppContext } from './context'

/** 렌더러가 그리는 데 필요한 현재 상태 전체. 바뀔 때마다 통째로 보낸다 */
export function buildSnapshot({ store, accounts, agents, files, refresher }: AppContext): Snapshot {
  const project = store.data.currentProject
  return {
    settings: store.data.settings,
    accounts: store.data.accounts,
    activeAccountId: store.data.activeAccountId,
    addingAccount: accounts.claude.adding,
    codexAccounts: store.data.codexAccounts ?? [],
    activeCodexAccountId: store.data.activeCodexAccountId,
    addingCodexAccount: accounts.codex.adding,
    antigravityAccounts: store.data.antigravityAccounts ?? [],
    activeAntigravityAccountId: store.data.activeAntigravityAccountId,
    addingAntigravityAccount: accounts.antigravity.adding,
    antigravityModels: refresher.antigravityModels,
    agyInstalled: isAgyInstalled(),
    codexModels: refresher.codexModels,
    claudeModels: agents.claudeModelList(),
    projects: store.data.projects,
    currentProject: project,
    agents: project ? agents.metas(project) : [],
    logs: project ? (store.data.logs[project] ?? []) : [],
    marks: project ? files.marks(project) : {}
  }
}
