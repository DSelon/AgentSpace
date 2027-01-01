import path from 'node:path'
import { PROVIDERS } from '../shared/providers'
import type { Provider } from '../shared/types'
import type { AccountService } from './accountService'
import { AntigravityAccountService } from './antigravity/accountService'
import { ClaudeAccountService } from './claude/accountService'
import { CodexAccountService } from './codex/accountService'
import type { Store } from './store'

/** 제공자별 계정 서비스. 폴더·목록·활성 계정·한도 상태가 서로 완전히 따로다 */
export class ProviderAccounts {
  readonly claude: ClaudeAccountService
  readonly codex: CodexAccountService
  /** 계정 폴더가 agy의 홈이 된다 */
  readonly antigravity: AntigravityAccountService

  constructor(store: Store, userData: string, openUrl: (url: string) => void) {
    this.claude = new ClaudeAccountService(store, path.join(userData, 'accounts'))
    this.codex = new CodexAccountService(store, path.join(userData, 'codex-accounts'), { openUrl })
    this.antigravity = new AntigravityAccountService(store, path.join(userData, 'antigravity-accounts'))
  }

  of(provider: Provider | undefined): AccountService {
    return this[provider ?? 'claude'] ?? this.claude
  }

  all(): AccountService[] {
    return PROVIDERS.map((p) => this[p])
  }

  /** 계정 id가 속한 제공자(없으면 undefined) */
  providerOf(id: string): Provider | undefined {
    return PROVIDERS.find((p) => this[p].get(id))
  }
}
