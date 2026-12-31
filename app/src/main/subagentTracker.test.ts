import { describe, expect, it, vi } from 'vitest'
import { SubagentTracker } from './subagentTracker'

describe('SubagentTracker: 기록에서 뒤늦게 만드는 도구 카드', () => {
  it('같은 카드의 내용을 바꾸고, 새 턴이 지운 서브는 되살리지 않는다', () => {
    const push = vi.fn()
    const t = new SubagentTracker({ snapshot: () => {}, push }, () => 'codex')
    t.onSubagent('a', { kind: 'subagent', phase: 'started', id: 's', toolUseId: 's', description: 'alpha' }, 'A')
    t.subCard('s', 'exec-1', '/root', 'agent_message', { message: '모름' })
    t.updateSubCard('s', 'exec-1', '/root', 'send_message', { message: 'BERRY' })
    expect(t.items('s')).toMatchObject([{ kind: 'tool', tool: 'send_message', input: { message: 'BERRY' }, callId: 'exec-1' }])
    expect(push.mock.calls.map(([e]) => e.type)).toEqual(['item', 'itemUpdate'])
    t.onSubagent('a', { kind: 'subagent', phase: 'ended', id: 's', status: 'completed' }, 'A')
    t.clearSubagents('a', true)
    t.subCard('s', 'exec-2', '/root', 'agent_message', {})
    t.updateSubCard('s', 'exec-1', '/root', 'followup_task', {})
    expect(t.list('a')).toEqual([])
  })
})

describe('SubagentTracker: 전송 명령 없이 끝난 Claude 내장 서브', () => {
  // 순서는 default 모드의 실제 SDK 출력(가짜 API): 답변 글 → task_updated → task_notification
  const run = (provider: 'claude' | 'codex', status: 'completed' | 'failed' | 'stopped', handback = false) => {
    const t = new SubagentTracker({ snapshot: () => {}, push: () => {} }, () => provider)
    t.onSubagent('a', { kind: 'subagent', phase: 'started', id: 'p', toolUseId: 'tp', description: '', type: 'orchestrator' }, 'A')
    t.onSubagent('a', { kind: 'subagent', phase: 'started', id: 's', toolUseId: 'ts', description: 'sub', parentId: 'p' }, 'A')
    if (handback) t.subItem('ts', 'tool', 'x', 'SubagentHandback', { message: 'DONE' })
    t.subItem('ts', 'assistant', 'DONE')
    const toMain = ['s', 's', 'p', 'p'].map((id) => t.onSubagent('a', { kind: 'subagent', phase: 'ended', id, status }, 'A'))
    return Object.assign(t, { toMain })
  }

  it('답변 뒤에 SendMessage 카드를, 호출자(부모 서브)에 peer를 한 번만 남긴다. tool_result로 온 사본은 거른다', () => {
    const t = run('claude', 'completed')
    expect(t.items('s')!.map((i) => i.kind)).toEqual(['assistant', 'tool'])
    expect(t.items('s')!.at(-1)).toMatchObject({ tool: 'SendMessage', input: { to: 'orchestrator', message: 'DONE' } })
    expect(t.items('p')).toMatchObject([{ kind: 'peer', text: 'DONE', from: 'sub', fromProvider: 'claude' }])
    expect(t.items('p')).toHaveLength(1)
    expect(t.isEcho('tp', 'DONE')).toBe(true)
    // 최상위 서브의 답은 메인이 받는다(여기서는 p에 답변이 없어 없다)
    expect(t.toMain).toEqual([undefined, undefined, undefined, undefined])
  })

  it('최상위 서브의 답은 메인 대화에 넣을 보고로 한 번만 돌려준다', () => {
    const t = new SubagentTracker({ snapshot: () => {}, push: () => {} })
    t.onSubagent('a', { kind: 'subagent', phase: 'started', id: 's', toolUseId: 'ts', description: 'sub' }, 'A')
    t.subItem('ts', 'assistant', 'DONE')
    const end = () => t.onSubagent('a', { kind: 'subagent', phase: 'ended', id: 's', status: 'completed' }, 'A')
    expect([end(), end()]).toEqual([{ text: 'DONE', from: 'sub', fromProvider: 'claude' }, undefined])
  })

  it('SubagentHandback을 불렀거나(자동 모드), 실패·중지했거나, Claude가 아니면 넣지 않는다', () => {
    for (const t of [run('claude', 'completed', true), run('claude', 'failed'), run('claude', 'stopped'), run('codex', 'completed')]) {
      expect(t.items('s')!.filter((i) => i.tool === 'SendMessage')).toEqual([])
      expect(t.items('p')).toBeUndefined()
    }
  })
})

describe('SubagentTracker: handback_report·재개와 보고 중복', () => {
  const start = () => {
    const t = new SubagentTracker({ snapshot: () => {}, push: () => {} })
    t.onSubagent('a', { kind: 'subagent', phase: 'started', id: 'p', toolUseId: 'tp', description: '', type: 'orchestrator' }, 'A')
    t.onSubagent('a', { kind: 'subagent', phase: 'started', id: 's', toolUseId: 'ts', description: 'sub', parentId: 'p' }, 'A')
    return t
  }
  const end = (t: SubagentTracker, report?: string) => t.onSubagent('a', { kind: 'subagent', phase: 'ended', id: 's', status: 'completed', ...(report ? { report } : {}) }, 'A')
  const peers = (t: SubagentTracker) => (t.items('p') ?? []).filter((i) => i.kind === 'peer').map((i) => i.text)

  it('SubagentHandback 항목이 없는데 handback_report가 와도 부모 peer는 하나다(알림 순서 무관)', () => {
    for (const order of [[undefined, 'REPORT'], ['REPORT', undefined]]) {
      const t = start()
      t.subItem('ts', 'assistant', 'DONE')
      for (const report of order) {
        end(t, report)
        t.subItem('tp', 'tool', 'x', 'Read', {}) // 사이에 부모의 다른 줄이 끼어도 같다
      }
      expect(peers(t)).toHaveLength(1)
    }
  })

  it('첫 실행에서 SubagentHandback을 불렀어도 재개 뒤 호출 없이 끝나면 카드·peer를 넣는다', () => {
    const t = start()
    t.subItem('ts', 'tool', 'x', 'SubagentHandback', { message: 'FIRST' })
    t.subItem('ts', 'assistant', 'FIRST')
    end(t)
    expect(peers(t)).toEqual([])
    t.subItem('ts', 'peer', '다시 해', undefined, undefined, 'A')
    t.subItem('ts', 'assistant', 'SECOND')
    end(t)
    end(t)
    expect(t.items('s')!.at(-1)).toMatchObject({ tool: 'SendMessage', input: { message: 'SECOND' } })
    expect(peers(t)).toEqual(['SECOND'])
  })
})
