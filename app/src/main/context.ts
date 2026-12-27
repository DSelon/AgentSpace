import type { PushEvent } from '../shared/types'
import type { AgentManager } from './agentManager'
import type { FileService } from './fileService'
import type { ProviderAccounts } from './providerAccounts'
import type { Refresher } from './refresher'
import type { Store } from './store'

/** index.ts가 만든 앱의 부품들. IPC와 스냅샷이 함께 쓴다 */
export interface AppContext {
  store: Store
  accounts: ProviderAccounts
  agents: AgentManager
  files: FileService
  refresher: Refresher
  /** 창에 이벤트를 보낸다 */
  push(e: PushEvent): void
  /** 바뀐 상태를 창에 보낸다(짧은 시간 안의 중복은 한 번으로) */
  pushSnapshot(): void
}
