import { describe, expect, it, vi } from 'vitest'
import type { AgentEvent } from '../../core/sdkMessages'
import { FakeCodexServer } from '../testing/fakeCodex'
import { CodexRpc } from './rpc'
import { CodexQuery, type CodexPrompter } from './session'

function setup(opts: Partial<ConstructorParameters<typeof CodexQuery>[1]> = {}, prompter?: Partial<CodexPrompter>) {
  const server = new FakeCodexServer()
  const rpc = new CodexRpc(server)
  const p: CodexPrompter = {
    approval: vi.fn(async () => ({ behavior: 'allow' as const, updatedInput: {} })),
    question: vi.fn(async () => ({ behavior: 'deny' as const, message: 'x' })),
    ...prompter
  }
  const q = new CodexQuery(rpc, { cwd: 'C:\\proj', name: '에이전트 1', ...opts }, p)
  const events: AgentEvent[] = []
  void (async () => {
    for await (const e of q) events.push(e)
  })()
  return { server, rpc, q, events, p }
}
const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0))

describe('CodexQuery 시작', () => {
  it('initialize → thread/start 후 init 이벤트(thread id가 세션 id)', async () => {
    const { server, q, events } = setup({ model: 'gpt-x', permission: 'readOnly' })
    await q.start('1.0.0')
    expect(server.sent.map((m) => m.method)).toEqual(expect.arrayContaining(['initialize', 'initialized', 'thread/start']))
    expect(server.requests('thread/start')[0].params).toMatchObject({ cwd: 'C:\\proj', model: 'gpt-x', approvalPolicy: 'on-request', sandbox: 'read-only' })
    await flush()
    expect(events[0]).toEqual({ kind: 'init', sessionId: 'thread-1', model: 'gpt-fake' })
    expect(server.requests('thread/name/set')[0]?.params).toEqual({ threadId: 'thread-1', name: '에이전트 1' })
  })

  it('이전 thread가 있으면 thread/resume으로 이어가고, 기록이 없어 실패하면 새로 시작한다', async () => {
    const ok = setup({ resumeThreadId: 'old' })
    ok.server.handlers['thread/resume'] = () => ({ thread: { id: 'old' }, model: 'm' })
    await ok.q.start('1')
    expect(ok.server.requests('thread/resume')[0].params).toMatchObject({ threadId: 'old' })
    expect(ok.server.requests('thread/start')).toHaveLength(0)

    const missing = setup({ resumeThreadId: 'gone' })
    missing.server.handlers['thread/resume'] = () => {
      throw new Error('no rollout found for thread id gone')
    }
    await missing.q.start('1')
    expect(missing.server.requests('thread/start')).toHaveLength(1)
    await flush()
    expect(missing.events[0]).toMatchObject({ kind: 'init', sessionId: 'thread-1' })
  })
})

describe('CodexQuery 턴', () => {
  it('startTurn은 turn/start로 입력·모델·추론 강도·권한을 보낸다(이미지는 localImage)', async () => {
    const { server, q } = setup({ model: 'gpt-x', effort: 'high', permission: 'default' })
    await q.start('1')
    q.startTurn('그림 봐', [{ name: 'a.png', mime: 'image/png', path: 'C:\\a.png' }])
    await flush()
    const params = server.requests('turn/start')[0].params
    expect(params).toMatchObject({ threadId: 'thread-1', model: 'gpt-x', effort: 'high', approvalPolicy: 'untrusted', sandboxPolicy: { type: 'workspaceWrite' } })
    expect(params.input).toEqual([{ type: 'text', text: '그림 봐', text_elements: [] }, { type: 'localImage', path: 'C:\\a.png' }])
  })

  it('모델·추론 강도·권한 변경은 다음 턴에 반영된다', async () => {
    const { server, q } = setup()
    await q.start('1')
    q.startTurn('a', [])
    await q.setModel('gpt-y')
    await q.setEffort('low')
    await q.setPermissionMode('readOnly')
    q.startTurn('b', [])
    await flush()
    const turns = server.requests('turn/start')
    expect(turns[0].params.model).toBeUndefined()
    expect(turns[1].params).toMatchObject({ model: 'gpt-y', effort: 'low', approvalPolicy: 'on-request', sandboxPolicy: { type: 'readOnly' } })
  })

  it('알림은 이벤트로 이어지고, 턴 시작 실패는 실패 결과로 끝난다', async () => {
    const { server, q, events } = setup()
    await q.start('1')
    server.notify('item/agentMessage/delta', { threadId: 'thread-1', delta: '안' })
    server.handlers['turn/start'] = () => {
      throw new Error('boom')
    }
    q.startTurn('x', [])
    await flush()
    expect(events).toContainEqual({ kind: 'delta', text: '안' })
    expect(events).toContainEqual({ kind: 'result', ok: false, text: 'boom' })
  })

  it('중단은 turn/interrupt(turn id 포함). turn/start 응답 전이면 응답 직후 보낸다', async () => {
    const { server, q } = setup()
    await q.start('1')
    q.startTurn('a', [])
    await q.interrupt() // 응답 전: 보류
    expect(server.requests('turn/interrupt')).toHaveLength(0)
    await flush()
    await flush()
    expect(server.requests('turn/interrupt')[0].params).toEqual({ threadId: 'thread-1', turnId: 'turn-1' })
  })

  it('close는 연결을 끝내고 이벤트 스트림을 닫는다', async () => {
    const { server, q } = setup()
    await q.start('1')
    q.close()
    expect(server.closed).toBe(true)
  })
})

describe('CodexQuery 서버 요청(승인·질문)', () => {
  it('명령 승인: 허용/항상 허용/거부를 Codex 결정으로 바꾼다', async () => {
    const approval = vi.fn()
    const { server, q } = setup({}, { approval })
    await q.start('1')
    approval.mockResolvedValueOnce({ behavior: 'allow', updatedInput: {} })
    expect((await server.ask('item/commandExecution/requestApproval', { threadId: 'thread-1', itemId: 'i', command: 'rm x' })).result).toEqual({ decision: 'accept' })
    expect(approval).toHaveBeenLastCalledWith('Bash', { command: 'rm x' }, { canAlways: true })
    approval.mockResolvedValueOnce({ behavior: 'allow', updatedInput: {}, updatedPermissions: [] })
    expect((await server.ask('item/commandExecution/requestApproval', { itemId: 'i', command: 'ls' })).result).toEqual({ decision: 'acceptForSession' })
    approval.mockResolvedValueOnce({ behavior: 'deny', message: 'x' })
    expect((await server.ask('item/commandExecution/requestApproval', { itemId: 'i', command: 'ls' })).result).toEqual({ decision: 'decline' })
  })

  it('파일 변경 승인은 item/started에서 기록한 경로를 보여 준다', async () => {
    const approval = vi.fn().mockResolvedValue({ behavior: 'allow', updatedInput: {} })
    const { server, q } = setup({}, { approval })
    await q.start('1')
    server.notify('item/started', { threadId: 'thread-1', item: { type: 'fileChange', id: 'f1', changes: [{ path: 'src/a.ts', kind: { type: 'add' }, diff: '' }] } })
    expect((await server.ask('item/fileChange/requestApproval', { itemId: 'f1', reason: '쓰기' })).result).toEqual({ decision: 'accept' })
    expect(approval).toHaveBeenCalledWith('apply_patch', { path: 'src/a.ts', description: '쓰기' }, { canAlways: true })
  })

  it('권한 요청: 허용하면 요청한 권한을 부여(항상=세션), 거부하면 빈 권한', async () => {
    const approval = vi.fn()
    const { server, q } = setup({}, { approval })
    await q.start('1')
    const perms = { network: { enabled: true }, fileSystem: null }
    approval.mockResolvedValueOnce({ behavior: 'allow', updatedInput: {}, updatedPermissions: [] })
    expect((await server.ask('item/permissions/requestApproval', { reason: '인터넷', permissions: perms })).result).toEqual({ permissions: { network: { enabled: true } }, scope: 'session' })
    approval.mockResolvedValueOnce({ behavior: 'deny', message: 'x' })
    expect((await server.ask('item/permissions/requestApproval', { permissions: perms })).result).toEqual({ permissions: {}, scope: 'turn' })
  })

  it('질문: 질문 id별 답 목록으로 응답', async () => {
    const question = vi.fn().mockResolvedValue({ behavior: 'allow', updatedInput: { answers: { '어느 쪽?': 'A, 직접 입력' } } })
    const { server, q } = setup({}, { question })
    await q.start('1')
    const res = await server.ask('item/tool/requestUserInput', { threadId: 'thread-1', itemId: 'i', isBlocking: true, questions: [{ id: 'q1', header: 'h', question: '어느 쪽?', isOther: true, isSecret: false, options: [{ label: 'A', description: 'a' }] }] })
    expect(res.result).toEqual({ answers: { q1: { answers: ['A', '직접 입력'] } } })
    expect(question.mock.calls[0][0]).toMatchObject({ questions: [{ question: '어느 쪽?', header: 'h', options: [{ label: 'A', description: 'a' }] }] })
  })

  it('건너뛴 질문은 빈 답, 지원하지 않는 요청은 오류로 응답', async () => {
    const { server, q } = setup()
    await q.start('1')
    const skipped = await server.ask('item/tool/requestUserInput', { questions: [{ id: 'q1', question: '?', options: null }] })
    expect(skipped.result).toEqual({ answers: { q1: { answers: [] } } })
    const unknown = await server.ask('item/tool/call', {})
    expect(unknown.error?.message).toContain('지원하지 않는')
  })
})
