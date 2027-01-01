import { describe, expect, it, vi } from 'vitest'
import { ClaudeAccountService } from './claude/accountService'
import { AgentManager } from './agentManager'

describe('한도 초기화 때 사용량(R4)', () => {
  it('sweepResets는 사용량을 지우지 않고 초기화된 계정의 사용량을 바로 다시 조회한 뒤 화면을 갱신한다', async () => {
    const usage = { five_hour: { status: 'rejected' as const, resetsAt: Date.now() - 1, utilizationPercent: 100, updatedAt: 1 } }
    const account = { id: 'acc', name: '계정 1', configDir: 'x', loggedIn: true, limitedUntil: Date.now() - 1, usage }
    const store = { data: { accounts: [account] }, save: vi.fn() }
    const accounts = new ClaudeAccountService(store as never, 'root')
    let done: () => void = () => undefined
    const fetchUsage = vi.spyOn(accounts, 'fetchUsage').mockImplementation(() => new Promise<void>((r) => (done = r)))
    const notify = { snapshot: vi.fn(), push: vi.fn() }
    const mgr = new AgentManager(store as never, accounts, {} as never, notify)
    mgr.sweepResets()
    expect(fetchUsage).toHaveBeenCalledWith('acc')
    expect(account.limitedUntil).toBeUndefined()
    expect(account.usage).toBe(usage)
    const before = notify.snapshot.mock.calls.length
    done()
    await vi.waitFor(() => expect(notify.snapshot.mock.calls.length).toBe(before + 1))
    mgr.shutdown()
  })
})
