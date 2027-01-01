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
    if (handback) t.subItem('ts', 'tool', 'x', { tool: 'SubagentHandback', input: { message: 'DONE' } })
    t.subItem('ts', 'assistant', 'DONE')
    const toMain = ['s', 's', 'p', 'p'].map((id) => t.onSubagent('a', { kind: 'subagent', phase: 'ended', id, status }, 'A'))
    return Object.assign(t, { toMain })
  }

  it('답변 뒤에 SendMessage 카드를, 호출자(부모 서브)에 peer를 한 번만 남긴다. tool_result로 온 사본은 거른다', () => {
    const t = run('claude', 'completed')
    expect(t.items('s')!.map((i) => i.kind)).toEqual(['tool']) // 답변 줄이 카드로 바뀐다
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
        t.subItem('tp', 'tool', 'x', { tool: 'Read', input: {} }) // 사이에 부모의 다른 줄이 끼어도 같다
      }
      expect(peers(t)).toHaveLength(1)
    }
  })

  it('첫 실행에서 SubagentHandback을 불렀어도 재개 뒤 호출 없이 끝나면 카드·peer를 넣는다', () => {
    const t = start()
    t.subItem('ts', 'tool', 'x', { tool: 'SubagentHandback', input: { message: 'FIRST' } })
    t.subItem('ts', 'assistant', 'FIRST')
    end(t)
    expect(peers(t)).toEqual([])
    t.subItem('ts', 'peer', '다시 해', { from: 'A' })
    t.subItem('ts', 'assistant', 'SECOND')
    end(t)
    end(t)
    expect(t.items('s')!.at(-1)).toMatchObject({ tool: 'SendMessage', input: { message: 'SECOND' } })
    expect(peers(t)).toEqual(['SECOND'])
  })
})

describe('SubagentTracker: 호출자에게 보고한 답변은 전송 카드로만 보인다', () => {
  const start = () => {
    const push = vi.fn()
    const t = new SubagentTracker({ snapshot: () => {}, push }, () => 'codex')
    t.onSubagent('a', { kind: 'subagent', phase: 'started', id: 's', toolUseId: 's', description: 'alpha' }, 'A')
    t.subItem('s', 'peer', '지시', { from: 'A' })
    const say = (text: string) => t.subItem('s', 'assistant', text)
    const send = (message: string) => t.subItem('s', 'tool', '/root', { tool: 'send_message', input: { target: '/root', message } })
    const shown = () => t.items('s')!.slice(1).map((i) => (i.kind === 'tool' ? `${i.tool}:${(i.input as { message?: string }).message ?? ''}` : i.text))
    return { t, push, say, send, shown }
  }

  it('답변이 먼저면 카드가 들어오며 그 답변 줄이 지워지고, 중간 글은 남는다', () => {
    const { t, push, say, send, shown } = start()
    say('중간 글')
    say('최종 답\n')
    const id = t.items('s')!.at(-1)!.id
    push.mockClear()
    send('최종 답')
    expect(shown()).toEqual(['중간 글', 'send_message:최종 답'])
    expect(push.mock.calls.map(([e]) => [e.type, e.id])).toEqual([['item', undefined], ['itemRemove', id]])
  })

  it('카드가 먼저면 같은 답변은 넣지 않고, 카드를 다시 알려 스트리밍 말풍선을 지운다', () => {
    const { t, push, say, send, shown } = start()
    send('최종 답')
    push.mockClear()
    say('최종 답')
    expect(shown()).toEqual(['send_message:최종 답'])
    expect(push.mock.calls.map(([e]) => [e.type, e.item.id])).toEqual([['item', t.items('s')!.at(-1)!.id]])
  })

  it('본문이 다른 보고(줄인 보고)는 둘 다 남는다', () => {
    const { say, send, shown } = start()
    say('긴 답변 전체')
    send('긴 답변…')
    say('긴 답변 전체')
    expect(shown()).toEqual(['긴 답변 전체', 'send_message:긴 답변…', '긴 답변 전체'])
  })

  it('호출자의 새 지시를 넘어 짝짓지 않는다(답변 먼저·카드 먼저). 다른 상대의 메시지는 턴을 나누지 않는다', () => {
    const next = (t: ReturnType<typeof start>['t']) => t.subItem('s', 'peer', '다시', { from: 'A' })
    const a = start()
    a.say('OK')
    next(a.t)
    a.say('다른 답')
    a.send('OK')
    expect(a.t.items('s')!.filter((i) => i.kind === 'assistant').map((i) => i.text)).toEqual(['OK', '다른 답'])
    const b = start()
    b.send('OK')
    next(b.t)
    b.say('OK')
    expect(b.t.items('s')!.at(-1)).toMatchObject({ kind: 'assistant', text: 'OK' })
    const c = start()
    c.say('OK')
    c.t.subItem('s', 'peer', '하위 보고', { from: 'child' })
    c.send('OK')
    expect(c.t.items('s')!.some((i) => i.kind === 'assistant')).toBe(false)
  })

  it('본문이 뒤늦게 채워진 카드(Codex exec)도 같은 화면이 된다', () => {
    const screen = (answerFirst: boolean) => {
      const { t, say, shown } = start()
      if (answerFirst) say('BERRY')
      t.subCard('s', 'exec-1', '/root', 'agent_message', { target: '/root', message: '모름' })
      if (!answerFirst) say('BERRY')
      t.updateSubCard('s', 'exec-1', '/root', 'send_message', { target: '/root', message: 'BERRY' })
      return shown()
    }
    expect(screen(true)).toEqual(['send_message:BERRY'])
    expect(screen(false)).toEqual(['send_message:BERRY'])
  })

  it('다음 지시 뒤에 늦게 읽힌 자동 보고 카드는 지난 턴의 마지막 답을 대신한다', () => {
    const { t, say, shown } = start()
    say('중간')
    say('OK')
    t.subItem('s', 'peer', '다시', { from: 'A' })
    t.subCard('s', 'amsg_1#send', '/root', 'send_message', { target: '/root', message: 'OK' })
    say('OK')
    expect(shown()).toEqual(['중간', '다시', 'send_message:OK', 'OK'])
  })

  it('형제에게 같은 글을 먼저 보낸 Claude 서브의 최종 답도 호출자에게 보고된다', () => {
    const t = new SubagentTracker({ snapshot: () => {}, push: () => {} })
    t.onSubagent('a', { kind: 'subagent', phase: 'started', id: 's', toolUseId: 'ts', description: 'sub' }, 'A')
    t.subItem('ts', 'tool', 'x', { tool: 'SendMessage', input: { to: 'sibling', message: 'DONE' } })
    t.subItem('ts', 'assistant', 'DONE')
    expect(t.onSubagent('a', { kind: 'subagent', phase: 'ended', id: 's', status: 'completed' }, 'A')).toMatchObject({ text: 'DONE' })
    expect(t.items('s')!.map((i) => (i.input as { to: string }).to)).toEqual(['sibling', 'A'])
  })

  it('전송 카드가 없으면 답변은 그대로다', () => {
    const { say, shown } = start()
    say('실패 안내')
    expect(shown()).toEqual(['실패 안내'])
  })
})
