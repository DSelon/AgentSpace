import { describe, expect, it } from 'vitest'
import { CodexNormalizer, isLimitError } from './codexMessages'

const main = (): CodexNormalizer => {
  const n = new CodexNormalizer()
  n.mainThreadId = 'main'
  return n
}

describe('CodexNormalizer', () => {
  it('에이전트 메시지 델타와 완료 메시지를 이벤트로', () => {
    const n = main()
    expect(n.handle('item/agentMessage/delta', { threadId: 'main', itemId: 'i', delta: '안녕' })).toEqual([{ kind: 'delta', text: '안녕' }])
    expect(n.handle('item/completed', { threadId: 'main', item: { type: 'agentMessage', id: 'i', text: '안녕하세요' } })).toEqual([{ kind: 'text', text: '안녕하세요' }])
    expect(n.handle('item/completed', { threadId: 'main', item: { type: 'agentMessage', id: 'i', text: '  ' } })).toEqual([])
  })

  it('명령 실행은 Bash 도구로 시작하고 완료되면 결과(ok)를 낸다', () => {
    const n = main()
    expect(n.handle('item/started', { threadId: 'main', item: { type: 'commandExecution', id: 'c1', command: 'ls -la' } })).toEqual([{ kind: 'tool', name: 'Bash', summary: 'ls -la', input: { command: 'ls -la' }, id: 'c1' }])
    expect(n.handle('item/completed', { threadId: 'main', item: { type: 'commandExecution', id: 'c1', command: 'ls', status: 'completed' } })).toEqual([{ kind: 'toolResult', id: 'c1', ok: true }])
    expect(n.handle('item/completed', { threadId: 'main', item: { type: 'commandExecution', id: 'c2', command: 'x', status: 'declined' } })).toEqual([{ kind: 'toolResult', id: 'c2', ok: false }])
  })

  it('파일 변경은 apply_patch 도구로 경로를 요약한다', () => {
    const n = main()
    const [ev] = n.handle('item/started', { threadId: 'main', item: { type: 'fileChange', id: 'f1', changes: [{ path: 'a.ts', kind: { type: 'add' }, diff: '' }, { path: 'b.ts', kind: { type: 'update', move_path: null }, diff: '' }] } })
    expect(ev).toMatchObject({ kind: 'tool', name: 'apply_patch', summary: 'a.ts, b.ts', id: 'f1', input: { changes: [{ path: 'a.ts', kind: 'add' }, { path: 'b.ts', kind: 'update' }] } })
  })

  it('턴 완료는 결과 이벤트(성공/실패/중단)', () => {
    const n = main()
    expect(n.handle('turn/completed', { threadId: 'main', turn: { status: 'completed', error: null } })).toEqual([{ kind: 'result', ok: true, text: '', sessionId: 'main' }])
    expect(n.handle('turn/completed', { threadId: 'main', turn: { status: 'interrupted', error: null } })).toMatchObject([{ kind: 'result', ok: false }])
    expect(n.handle('turn/completed', { threadId: 'main', turn: { status: 'failed', error: { message: '실패', codexErrorInfo: 'other' } } })).toEqual([{ kind: 'result', ok: false, text: '실패', sessionId: 'main' }])
  })

  it('사용량 한도 오류로 끝난 턴은 한도 도달을 먼저 알린다', () => {
    const n = main()
    const evs = n.handle('turn/completed', { threadId: 'main', turn: { status: 'failed', error: { message: 'limit', codexErrorInfo: 'usageLimitExceeded' } } })
    expect(evs.map((e) => e.kind)).toEqual(['limitReached', 'result'])
  })

  it('error 알림은 재시도하지 않는 사용량 한도만 한도 도달로', () => {
    const n = main()
    expect(n.handle('error', { threadId: 'main', willRetry: false, error: { message: 'x', codexErrorInfo: 'usageLimitExceeded' } })).toEqual([{ kind: 'limitReached' }])
    expect(n.handle('error', { threadId: 'main', willRetry: true, error: { message: 'x', codexErrorInfo: 'usageLimitExceeded' } })).toEqual([])
    expect(n.handle('error', { threadId: 'main', willRetry: false, error: { message: 'x', codexErrorInfo: 'rateLimitExceeded' } })).toEqual([])
    expect(isLimitError('usageLimitExceeded')).toBe(true)
    expect(isLimitError({ httpConnectionFailed: { httpStatusCode: 500 } })).toBe(false)
  })

  it('계정 한도 알림은 사용량 갱신, 가득 차면 한도 도달(초기화 시각 ms)', () => {
    const n = main()
    const evs = n.handle('account/rateLimits/updated', { rateLimits: { primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: 2000 }, secondary: { usedPercent: 3, windowDurationMins: 10080, resetsAt: 9000 } } })
    expect(evs.map((e) => e.kind)).toEqual(['usageInfo', 'limitReached'])
    expect(evs[1]).toEqual({ kind: 'limitReached', resetsAt: 2_000_000 })
  })

  it('컨텍스트 사용량: 마지막 요청 토큰과 윈도우 크기', () => {
    const n = main()
    expect(n.handle('thread/tokenUsage/updated', { threadId: 'main', tokenUsage: { total: { totalTokens: 9999 }, last: { totalTokens: 1200 }, modelContextWindow: 258000 } })).toEqual([{ kind: 'context', tokens: 1200, max: 258000 }])
  })

  describe('서브에이전트', () => {
    it('부모 thread가 있는 thread/started는 서브에이전트 시작, 이후 그 thread 이벤트는 sub로 귀속', () => {
      const n = main()
      const started = n.handle('thread/started', { thread: { id: 'sub1', parentThreadId: 'main', agentNickname: 'Ada', agentRole: 'explorer', preview: '' } })
      expect(started).toEqual([{ kind: 'subagent', phase: 'started', id: 'sub1', description: 'Ada', type: 'explorer', toolUseId: 'sub1', parentId: undefined }])
      expect(n.handle('item/agentMessage/delta', { threadId: 'sub1', delta: 'x' })).toEqual([{ kind: 'delta', text: 'x', sub: 'sub1' }])
      expect(n.handle('item/started', { threadId: 'sub1', item: { type: 'commandExecution', id: 'k', command: 'pwd' } })[0]).toMatchObject({ kind: 'tool', sub: 'sub1' })
      expect(n.handle('item/completed', { threadId: 'sub1', item: { type: 'agentMessage', id: 'm', text: '결과' } })).toEqual([{ kind: 'text', text: '결과', sub: 'sub1' }])
    })

    it('서브에이전트가 띄운 서브(중첩)는 parentId가 부모 서브의 id', () => {
      const n = main()
      n.handle('thread/started', { thread: { id: 'sub1', parentThreadId: 'main' } })
      const [ev] = n.handle('thread/started', { thread: { id: 'sub2', parentThreadId: 'sub1' } })
      expect(ev).toMatchObject({ kind: 'subagent', id: 'sub2', parentId: 'sub1' })
    })

    it('모르는 thread의 이벤트와 서브의 턴 완료는 메인 상태에 영향 없음', () => {
      const n = main()
      expect(n.handle('item/agentMessage/delta', { threadId: 'ghost', delta: 'x' })).toEqual([])
      n.handle('thread/started', { thread: { id: 'sub1', parentThreadId: 'main' } })
      expect(n.handle('turn/completed', { threadId: 'sub1', turn: { status: 'completed' } })).toEqual([])
      expect(n.handle('error', { threadId: 'sub1', willRetry: false, error: { codexErrorInfo: 'usageLimitExceeded' } })).toEqual([])
    })

    it('spawnAgent 호출 완료는 서브에이전트(없으면 등록)와 그 서브의 지시(peer)를 만든다', () => {
      const n = main()
      const evs = n.handle('item/completed', { threadId: 'main', item: { type: 'collabAgentToolCall', id: 'c', tool: 'spawnAgent', status: 'completed', prompt: '조사해 줘', receiverThreadIds: ['sub9'], agentsStates: {} } })
      expect(evs).toEqual([
        { kind: 'toolResult', id: 'c', ok: true },
        { kind: 'subagent', phase: 'started', id: 'sub9', description: '', toolUseId: 'sub9', parentId: undefined },
        { kind: 'peer', from: '', text: '조사해 줘', sub: 'sub9' }
      ])
    })

    it('collab의 agentsStates와 subAgentActivity로 서브에이전트를 끝낸다', () => {
      const n = main()
      n.handle('thread/started', { thread: { id: 'sub1', parentThreadId: 'main' } })
      const evs = n.handle('item/completed', { threadId: 'main', item: { type: 'collabAgentToolCall', id: 'w', tool: 'wait', status: 'completed', receiverThreadIds: ['sub1'], prompt: null, agentsStates: { sub1: { status: 'completed', message: null } } } })
      expect(evs).toContainEqual({ kind: 'subagent', phase: 'ended', id: 'sub1', status: 'completed' })
      const act = n.handle('item/completed', { threadId: 'main', item: { type: 'subAgentActivity', id: 'a', kind: 'interrupted', agentThreadId: 'sub1', agentPath: 'p' } })
      expect(act).toContainEqual({ kind: 'subagent', phase: 'ended', id: 'sub1', status: 'stopped' })
    })
  })
})

const WIN_PATH = String.raw`C:\codex\generated_images\a\ig_1.png`

describe('CodexNormalizer imageGeneration', () => {
  it('시작하면 ImageGeneration 카드를 낸다', () => {
    const evs = main().handle('item/started', { threadId: 'main', item: { type: 'imageGeneration', id: 'g1', status: 'inProgress', revisedPrompt: '노란 머리 소녀' } })
    expect(evs).toEqual([{ kind: 'tool', name: 'ImageGeneration', summary: '노란 머리 소녀', input: { status: 'inProgress' }, id: 'g1' }])
  })

  it('성공하면 savedPath가 든 결과 카드와 성공 결과를 낸다', () => {
    const evs = main().handle('item/completed', { threadId: 'main', item: { type: 'imageGeneration', id: 'g1', status: 'completed', savedPath: WIN_PATH, failure: null } })
    expect(evs[0]).toMatchObject({ kind: 'tool', name: 'ImageGeneration', summary: 'ig_1.png', id: 'g1#result', input: { savedPath: WIN_PATH } })
    expect(evs.slice(1)).toEqual([{ kind: 'toolResult', id: 'g1', ok: true }, { kind: 'toolResult', id: 'g1#result', ok: true }])
  })

  it('실패하면 사유를 요약에 담고 실패 결과를 낸다', () => {
    const evs = main().handle('item/completed', { threadId: 'main', item: { type: 'imageGeneration', id: 'g2', status: 'failed', savedPath: null, failure: { type: 'usageLimitExceeded', limitId: 'x', resetsAt: 1 } } })
    expect(evs[0]).toMatchObject({ kind: 'tool', summary: '이미지 생성 한도 초과', id: 'g2#result' })
    expect(evs.slice(1)).toEqual([{ kind: 'toolResult', id: 'g2', ok: false }, { kind: 'toolResult', id: 'g2#result', ok: false }])
  })

  it('서브에이전트의 이미지 생성은 그 서브에 귀속된다', () => {
    const n = main()
    n.handle('thread/started', { thread: { id: 'sub1', parentThreadId: 'main' } })
    const evs = n.handle('item/completed', { threadId: 'sub1', item: { type: 'imageGeneration', id: 'g3', status: 'completed', savedPath: '/x/a.png' } })
    expect(evs[0]).toMatchObject({ kind: 'tool', sub: 'sub1' })
  })
})
