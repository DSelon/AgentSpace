import { describe, expect, it } from 'vitest'
import { CodexNormalizer, codexSubName, isLimitError } from './codexMessages'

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
    expect(n.handle('item/completed', { threadId: 'main', item: { type: 'commandExecution', id: 'c2', command: 'x', status: 'declined' } })).toEqual([{ kind: 'toolResult', id: 'c2', ok: false, notRun: true }])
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

/** codex 0.172.0 app-server가 실제로 보낸 모양(서브의 thread/started는 오지 않는다). v1은 collabAgentToolCall, v2는 subAgentActivity */
describe('CodexNormalizer 서브에이전트 모델·추론 강도', () => {
  const spawn = (status: string, receivers: string[], model: string, effort: string): Record<string, unknown> => ({ type: 'collabAgentToolCall', id: 'c', tool: 'spawnAgent', status, receiverThreadIds: receivers, prompt: '일', model, reasoningEffort: effort, agentsStates: {} })
  const activity = (kind: string, id: string, model: string | null, effort: string | null): Record<string, unknown> => ({ type: 'subAgentActivity', id: 'a', kind, agentThreadId: id, agentPath: `/root/${id}`, model, reasoningEffort: effort })
  const models = (evs: unknown[]): unknown[] => (evs as { kind: string }[]).filter((e) => e.kind === 'subModel')

  it('spawnAgent 완료 항목의 값(지정·상속 모두)을 서브가 생기는 즉시 낸다. 시작 항목의 요청 값은 쓰지 않는다', () => {
    const n = main()
    expect(n.handle('item/started', { threadId: 'main', item: spawn('inProgress', [], '', 'medium') }).filter((e) => e.kind === 'subModel')).toEqual([])
    const evs = n.handle('item/completed', { threadId: 'main', item: spawn('completed', ['s1'], 'gpt-5.5', 'medium') })
    expect(evs.map((e) => e.kind)).toEqual(['toolResult', 'subagent', 'subModel', 'peer'])
    expect(models(evs)).toEqual([{ kind: 'subModel', sub: 's1', model: 'gpt-5.5', effort: 'medium' }])
  })

  it('중첩 서브(서브 thread에서 온 spawnAgent)도 값을 낸다', () => {
    const n = main()
    n.handle('item/completed', { threadId: 'main', item: spawn('completed', ['s1'], 'gpt-5.5', 'medium') })
    const evs = n.handle('item/completed', { threadId: 's1', item: spawn('completed', ['s2'], 'gpt-5.5', 'high') })
    expect(evs).toContainEqual(expect.objectContaining({ kind: 'subagent', id: 's2', parentId: 's1' }))
    expect(models(evs)).toEqual([{ kind: 'subModel', sub: 's2', model: 'gpt-5.5', effort: 'high' }])
  })

  it('subAgentActivity의 값을 내고, 값이 빈 완료 활동은 아는 값을 지우지 않는다. 서브가 띄운 서브는 parentId를 잇는다', () => {
    const n = main()
    const evs = n.handle('item/completed', { threadId: 'main', item: activity('started', 's1', 'gpt-5.6-luna', 'low') })
    expect(models(evs)).toEqual([{ kind: 'subModel', sub: 's1', model: 'gpt-5.6-luna', effort: 'low' }])
    expect(models(n.handle('item/completed', { threadId: 'main', item: activity('completed', 's1', null, null) }))).toEqual([])
    expect(n.handle('item/completed', { threadId: 's1', item: activity('started', 's2', 'gpt-5.5', 'high') })).toContainEqual(expect.objectContaining({ kind: 'subagent', id: 's2', parentId: 's1' }))
  })

  it('thread/started의 값을 내고, spawnAgent 항목의 값은 그것을 덮지 않는다', () => {
    const n = main()
    const evs = n.handle('thread/started', { thread: { id: 's1', parentThreadId: 'main', model: 'gpt-5.5', reasoningEffort: 'high' } })
    expect(models(evs)).toEqual([{ kind: 'subModel', sub: 's1', model: 'gpt-5.5', effort: 'high' }])
    expect(models(n.handle('item/completed', { threadId: 'main', item: spawn('completed', ['s1'], 'gpt-5.6-sol', 'low') }))).toEqual([])
  })

  it('thread/settings/updated와 model/rerouted로 바뀐 값을 따라간다. null은 지우지 않고, 메인 thread는 제외한다', () => {
    const n = main()
    expect(n.handle('thread/settings/updated', { threadId: 's1', threadSettings: { model: 'gpt-5.5', effort: 'low' } })).toEqual([]) // 아직 목록에 없음: 담아 둔다
    const evs = n.handle('item/completed', { threadId: 'main', item: spawn('completed', ['s1'], 'gpt-5.6-sol', 'medium') })
    expect(models(evs)).toEqual([{ kind: 'subModel', sub: 's1', model: 'gpt-5.5', effort: 'low' }])
    expect(n.handle('thread/settings/updated', { threadId: 's1', threadSettings: { model: 'gpt-5.5', effort: null } })).toEqual([])
    expect(n.handle('model/rerouted', { threadId: 's1', turnId: 't', fromModel: 'gpt-5.5', toModel: 'gpt-5.6-terra', reason: 'x' })).toEqual([{ kind: 'subModel', sub: 's1', model: 'gpt-5.6-terra', effort: 'low' }])
    expect(n.handle('model/rerouted', { threadId: 'main', turnId: 't', fromModel: 'a', toModel: 'b', reason: 'x' })).toEqual([])
  })
})

describe('Codex 서브에이전트 이름', () => {
  it('역할은 종류(기본 역할 default는 뺀다), 별명은 설명', () => {
    expect(codexSubName({ agentNickname: 'Raman', agentRole: 'explorer' })).toEqual({ description: 'Raman', type: 'explorer' })
    expect(codexSubName({ agentNickname: 'Maxwell', agentRole: null })).toEqual({ description: 'Maxwell' })
    expect(codexSubName({ agentNickname: 'Maxwell', agentRole: 'default' })).toEqual({ description: 'Maxwell' })
    expect(codexSubName(undefined)).toEqual({ description: '' })
  })

  it('v2의 agentPath는 마지막 작업 이름만 쓴다(중첩 포함)', () => {
    const n = main()
    const item = (id: string, agentPath: string) => ({ type: 'subAgentActivity', id: 'a', kind: 'started', agentThreadId: id, agentPath })
    expect(n.handle('item/completed', { threadId: 'main', item: item('s1', '/root/alpha_task') })[0]).toMatchObject({ description: 'alpha_task' })
    expect(n.handle('item/completed', { threadId: 's1', item: item('s2', '/root/alpha_task/gamma_task') })[0]).toMatchObject({ description: 'gamma_task', parentId: 's1' })
  })

  it('이미 아는 서브의 thread/started는 이름을 버리지 않고 낸다', () => {
    const n = main()
    n.handle('item/completed', { threadId: 'main', item: { type: 'collabAgentToolCall', id: 'c', tool: 'spawnAgent', status: 'completed', receiverThreadIds: ['s1'], prompt: '일', agentsStates: {} } })
    expect(n.handle('thread/started', { thread: { id: 's1', parentThreadId: 'main', agentNickname: 'Raman', agentRole: 'explorer' } })).toContainEqual({ kind: 'subName', sub: 's1', description: 'Raman', type: 'explorer' })
  })

  it('서브가 서브를 띄운 지시의 보낸 쪽은 상위 서브다', () => {
    const n = main()
    const spawn = (receiver: string) => ({ type: 'collabAgentToolCall', id: `c-${receiver}`, tool: 'spawnAgent', status: 'completed', receiverThreadIds: [receiver], prompt: '일', agentsStates: {} })
    expect(n.handle('item/completed', { threadId: 'main', item: spawn('s1') }).find((e) => e.kind === 'peer')).not.toHaveProperty('fromTool')
    expect(n.handle('item/completed', { threadId: 's1', item: spawn('s2') })).toContainEqual(expect.objectContaining({ kind: 'peer', sub: 's2', fromTool: 's1' }))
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

describe('codex 0.172 multi-agent v2 알림(실제 출력)', () => {
  const MAIN = '01a2b10f-95c0-77b1-9426-d0b4c865944d'
  const ALPHA = '01a2b10f-9c41-7811-9610-fee7e2c9fda9'
  const setup = (): CodexNormalizer => {
    const n = new CodexNormalizer()
    n.mainThreadId = MAIN
    return n
  }
  const item = (threadId: string, it: object) => ({ threadId, item: it })
  const activity = (threadId: string, kind: string, agentThreadId: string, agentPath: string) =>
    item(threadId, { type: 'subAgentActivity', id: 'call_1', model: null, reasoningEffort: null, kind, agentThreadId, agentPath })

  it('서브가 메인에게 보낸 send_message(interacted)로 메인을 서브로 만들지 않는다', () => {
    const n = setup()
    n.handle('item/completed', activity(MAIN, 'started', ALPHA, '/root/alpha'))
    expect(n.handle('item/completed', activity(ALPHA, 'interacted', MAIN, '/root'))).toEqual([])
    expect(n.threadOfPath('/root/alpha')).toBe(ALPHA)
  })

  it('보낸 쪽이 상위가 아닌 interacted로 처음 알게 된 서브의 상위는 경로로 정한다', () => {
    const n = setup()
    n.handle('item/completed', activity(MAIN, 'started', ALPHA, '/root/alpha'))
    n.handle('item/completed', activity(ALPHA, 'started', 'beta', '/root/alpha/beta'))
    const fresh = setup()
    fresh.handle('item/completed', activity(MAIN, 'interacted', ALPHA, '/root/alpha'))
    expect(fresh.handle('item/completed', activity(MAIN, 'interacted', 'beta', '/root/alpha/beta'))).toMatchObject([{ id: 'beta', parentId: ALPHA }])
  })

  it('clock.sleep(sleep 항목)을 도구로 보이고, 끝난 서브의 turn/started는 다시 작업 중으로 알린다', () => {
    const n = setup()
    const sleep = { type: 'sleep', id: 'call_2', durationMs: 6000 }
    expect(n.handle('item/started', item(MAIN, sleep))).toEqual([{ kind: 'tool', name: 'Sleep', summary: '6초', input: { durationMs: 6000 }, id: 'call_2' }])
    expect(n.handle('item/completed', item(MAIN, sleep))).toEqual([{ kind: 'toolResult', id: 'call_2', ok: true }])
    n.handle('item/completed', activity(MAIN, 'started', ALPHA, '/root/alpha'))
    expect(n.handle('turn/started', { threadId: ALPHA, turn: { id: 't' } })).toEqual([{ kind: 'subagent', phase: 'started', id: ALPHA, toolUseId: ALPHA, description: '' }])
    expect(n.handle('turn/started', { threadId: MAIN, turn: { id: 't' } })).toEqual([])
  })

  it('다른 AI CLI를 부른 명령은 출력도 낸다', () => {
    const command = '"C:\\\\WINDOWS\\\\System32\\\\WindowsPowerShell\\\\v1.0\\\\powershell.exe" -Command "claude -p \'FAIL this one\' --model haiku"'
    const run = { type: 'commandExecution', id: 'exec-d7b0b3', command, status: 'failed', exitCode: 1, aggregatedOutput: 'claude-STUB-ERROR  \r\n' }
    expect(setup().handle('item/completed', item(MAIN, run))).toEqual([
      { kind: 'shellOutput', id: 'exec-d7b0b3', text: 'claude-STUB-ERROR  \r\n' },
      { kind: 'toolResult', id: 'exec-d7b0b3', ok: false }
    ])
    expect(setup().handle('item/completed', item(MAIN, { ...run, command: 'echo hi' }))).toEqual([{ kind: 'toolResult', id: 'exec-d7b0b3', ok: false }])
  })
})

describe('codex 0.172에서 본 추가 지시·중단', () => {
  const setup = () => {
    const n = new CodexNormalizer()
    n.mainThreadId = 'main'
    return n
  }
  // .scratch/codex-plain/out/v1의 sendInput 항목 모양
  const input = { type: 'collabAgentToolCall', id: 'exec-f03c8788', tool: 'sendInput', status: 'completed', senderThreadId: 'main', receiverThreadIds: ['sub9'], prompt: 'DATE-40 hello', model: null, reasoningEffort: null, agentsStates: { sub9: { status: 'running', message: null } } }
  const peers = (n: CodexNormalizer, method: string, item: object) => n.handle(method, { threadId: 'main', item }).filter((e) => e.kind === 'peer')

  it('v1 sendInput의 prompt는 완료 항목에서 받는 서브의 말풍선이 된다', () => {
    const n = setup()
    n.handle('item/completed', { threadId: 'main', item: { type: 'collabAgentToolCall', id: 'c', tool: 'spawnAgent', status: 'completed', prompt: '일', receiverThreadIds: ['sub9'], agentsStates: {} } })
    expect(peers(n, 'item/started', { ...input, status: 'inProgress' })).toEqual([])
    expect(peers(n, 'item/completed', input)).toEqual([{ kind: 'peer', from: '', text: 'DATE-40 hello', sub: 'sub9', unique: true }])
  })

  it('목록에 없는 서브(앱을 다시 켠 뒤)는 등록하고 보여 준다', () => {
    const evs = setup().handle('item/completed', { threadId: 'main', item: input })
    expect(evs.filter((e) => e.kind === 'subagent' || e.kind === 'peer').map((e) => e.kind)).toEqual(['subagent', 'peer'])
  })

  it('실패한 sendInput은 말풍선도 등록도 만들지 않는다', () => {
    const evs = setup().handle('item/completed', { threadId: 'main', item: { ...input, status: 'failed' } })
    expect(evs.filter((e) => e.kind === 'subagent' || e.kind === 'peer')).toEqual([])
  })

  it('exec 안의 interrupt_agent만 카드를 만든다(직접 호출 call_의 카드는 rollout에서 온다)', () => {
    const n = setup()
    const interrupted = (id: string) => ({ type: 'subAgentActivity', id, kind: 'interrupted', agentThreadId: 'sub1', agentPath: '/root/alpha' })
    const cards = (id: string) => n.handle('item/completed', { threadId: 'main', item: interrupted(id) }).filter((e) => e.kind === 'tool' || e.kind === 'toolResult')
    expect(cards('exec-1')).toEqual([
      { kind: 'tool', name: 'interrupt_agent', summary: 'alpha', input: { target: 'alpha' }, id: 'exec-1', passive: true },
      { kind: 'toolResult', id: 'exec-1' }
    ])
    expect(cards('call_1')).toEqual([])
  })
})
