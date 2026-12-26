import { describe, expect, it, vi } from 'vitest'
import { SubagentTracker } from './subagentTracker'

describe('SubagentTracker: 기록에서 뒤늦게 만드는 도구 카드', () => {
  it('같은 카드의 내용을 바꾸고, 새 턴이 지운 서브는 되살리지 않는다', () => {
    const push = vi.fn()
    const t = new SubagentTracker({ snapshot: () => {}, push }, () => 'codex')
    t.onSubagent('a', { kind: 'subagent', phase: 'started', id: 's', toolUseId: 's', description: 'alpha' })
    t.subCard('s', 'exec-1', '/root', 'agent_message', { message: '모름' })
    t.updateSubCard('s', 'exec-1', '/root', 'send_message', { message: 'BERRY' })
    expect(t.items('s')).toMatchObject([{ kind: 'tool', tool: 'send_message', input: { message: 'BERRY' }, callId: 'exec-1' }])
    expect(push.mock.calls.map(([e]) => e.type)).toEqual(['item', 'itemUpdate'])
    t.onSubagent('a', { kind: 'subagent', phase: 'ended', id: 's', status: 'completed' })
    t.clearSubagents('a', true)
    t.subCard('s', 'exec-2', '/root', 'agent_message', {})
    t.updateSubCard('s', 'exec-1', '/root', 'followup_task', {})
    expect(t.list('a')).toEqual([])
  })
})
