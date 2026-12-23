import { planTranscript } from '../../core/transcript'
import type { Account } from '../../shared/types'
import type { AccountService } from '../accountService'
import type { AgentState } from './state'
import type { Located } from './types'

/** 제공자의 대화 기록이 계정 폴더에 있는지 보고, 다른 계정 폴더로 복사하는 방법 */
export interface TranscriptFiles {
  has(sessionId: string, configDir: string): boolean
  transfer(sessionId: string, fromDir: string, toDir: string): boolean
}

/**
 * 이어서 열기 전에 대화 기록이 이 계정 폴더에 있도록 준비한다. 수동 전환, 다른 에이전트의 자동 전환 등
 * 어떤 경로로 계정이 바뀌었든 여기서 한 번에 처리한다(마지막 사용 계정을 복사 원본으로 우선).
 */
export function prepareTranscript(state: AgentState, loc: Located, account: Account, accounts: AccountService, files: TranscriptFiles): void {
  const { sessionId, lastAccountId } = loc.agent
  if (!sessionId) return
  const plan = planTranscript({
    targetId: account.id,
    lastUsedId: lastAccountId,
    accountIds: accounts.list().map((a) => a.id),
    has: (id) => {
      const a = accounts.get(id)
      return !!a && files.has(sessionId, a.configDir)
    }
  })
  if (plan.type === 'copy') {
    const from = accounts.get(plan.fromId)
    if (from && files.transfer(sessionId, from.configDir, account.configDir)) return
  }
  if (plan.type === 'missing' || plan.type === 'copy') {
    state.item(loc, 'system', '이전 대화 기록을 이 계정으로 옮기지 못해 대화 문맥이 이어지지 않을 수 있습니다.')
  }
}
