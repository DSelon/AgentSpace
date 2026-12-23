import { nextUsageReset } from '../core/limits'
import type { AntigravityModelInfo, CodexModelInfo, Provider } from '../shared/types'
import type { AgentManager } from './agentManager'
import type { ProviderAccounts } from './providerAccounts'

const USAGE_POLL_MS = 5 * 60 * 1000

/** 계정 사용량과 모델 목록을 때맞춰 다시 조회한다(에이전트 실행 없이) */
export class Refresher {
  codexModels: CodexModelInfo[] = []
  antigravityModels: AntigravityModelInfo[] = []
  private resetTimers: Partial<Record<Provider, NodeJS.Timeout>> = {}

  constructor(
    private accounts: ProviderAccounts,
    private agents: AgentManager,
    private pushSnapshot: () => void
  ) {}

  /** 앱 시작 때: 모든 계정의 로그인 상태·사용량과 모델 목록을 읽고, 사용 중인 계정은 주기적으로 다시 조회한다 */
  start(): void {
    void (async () => {
      for (const svc of this.accounts.all()) {
        for (const a of [...svc.list()]) {
          await svc.refreshStatus(a.id)
          this.pushSnapshot()
          await this.usage(a.id)
        }
      }
    })()
    this.models('codex')
    this.models('antigravity')
    setInterval(() => {
      for (const svc of this.accounts.all()) void this.usage(svc.active()?.id)
    }, USAGE_POLL_MS)
  }

  /** 사용량을 조회해 반영한다(Claude: SDK usage 조회, Codex: account/rateLimits/read, Antigravity: agy usage --json). 앱 시작, 계정 추가/전환/새로고침, 주기적으로, 사용 중인 계정의 구간 초기화 시각이 지나면 호출. */
  async usage(id: string | undefined): Promise<void> {
    if (!id) return
    const provider = this.accounts.providerOf(id)
    if (!provider) return
    const svc = this.accounts.of(provider)
    await svc.fetchUsage(id)
    this.pushSnapshot()
    // 사용 중인 계정의 구간이 초기화되면 바로 다시 조회한다(그사이 지난 구간은 0%로 보인다)
    clearTimeout(this.resetTimers[provider])
    const next = nextUsageReset(svc.active()?.usage, Date.now())
    if (next !== undefined) this.resetTimers[provider] = setTimeout(() => void this.usage(svc.active()?.id), Math.min(next - Date.now() + 1000, 2 ** 31 - 1))
  }

  /** 제공자가 알려 주는 모델 목록을 읽어 반영한다(실패하면 이전 목록 유지). Claude는 세션이 알려 준다 */
  models(provider: Provider | undefined): void {
    if (provider === 'codex') void this.loadCodexModels()
    if (provider === 'antigravity') void this.loadAntigravityModels()
  }

  private async loadCodexModels(): Promise<void> {
    const list = await this.accounts.codex.listModels()
    if (list.length === 0) return
    this.codexModels = list
    this.agents.setCodexModels(list)
  }

  private async loadAntigravityModels(): Promise<void> {
    const list = await this.accounts.antigravity.listModels()
    if (list.length === 0) return
    this.antigravityModels = list
    this.agents.setAntigravityModels(list)
  }
}
