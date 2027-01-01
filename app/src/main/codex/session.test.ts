import { describe, expect, it, vi } from 'vitest'
import type { AgentEvent } from '../../core/agentEvent'
import { FakeCodexServer } from '../testing/fakeCodex'
import { CodexRpc } from './rpc'
import { ROOT_AGENT_HINT, SUBAGENT_HINT } from './multiAgentHint'
import type { CodexPrompter } from './serverRequests'
import { CodexQuery } from './session'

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

/** 새 thread와 이어 열기에 항상 보내는 설정: 에이전트 간 메시지 본문이 평문으로 남는다 */
const PLAIN = { features: { multi_agent_v2: { non_code_mode_only: false, root_agent_usage_hint_text: ROOT_AGENT_HINT, subagent_usage_hint_text: SUBAGENT_HINT } } }

describe('역할 안내 교체', () => {
  it('협업 도구가 exec 안에 있다고 말하고, 설정에 따라 달라지는 값은 적지 않는다', () => {
    for (const text of [ROOT_AGENT_HINT, SUBAGENT_HINT]) {
      expect(text).toContain('tools.collaboration__<name>')
      expect(text).not.toMatch(/cannot be called from inside|\d+ available concurrency|<\/?multi_agent_role>[\s\S]*<multi_agent_role>/)
      expect(text.startsWith('<multi_agent_role>') && text.endsWith('</multi_agent_role>')).toBe(true)
    }
    expect(SUBAGENT_HINT).toContain('NEW_TASK')
  })
})

describe('Windows 샌드박스: 자동 모드에서 작업 폴더 안 파일 작업이 승인을 묻지 않아야 한다', () => {
  /** 실제 app-server(0.172, Windows)의 동작: 샌드박스를 켜지 않으면 workspace-write 요청이 readOnly로 낮아진다 */
  const effective: Record<string, unknown>[] = []
  const realistic = (p: unknown): unknown => {
    const q = p as { sandbox?: string; config?: { windows?: { sandbox?: string } } }
    const downgraded = q.sandbox === 'workspace-write' && !q.config?.windows?.sandbox
    const sandbox = downgraded ? { type: 'readOnly', networkAccess: false } : q.sandbox === 'workspace-write' ? { type: 'workspaceWrite', writableRoots: [] } : { type: 'readOnly', networkAccess: false }
    effective.push(sandbox)
    return { thread: { id: 'thread-1' }, model: 'm', sandbox }
  }

  it('Windows에서는 thread/start에 unelevated 샌드박스 설정을 보내 workspace-write가 유지된다', async () => {
    effective.length = 0
    const { server, q } = setup({ windows: true, permission: 'auto' })
    server.handlers['thread/start'] = realistic
    await q.start('1')
    expect(server.requests('thread/start')[0].params.config).toEqual({ ...PLAIN, windows: { sandbox: 'unelevated' } })
    expect(effective[0]).toMatchObject({ type: 'workspaceWrite' })
  })

  it('이전 thread를 이어서 열 때(thread/resume)도 같은 설정을 보낸다', async () => {
    effective.length = 0
    const { server, q } = setup({ windows: true, resumeThreadId: 'old' })
    server.handlers['thread/resume'] = realistic
    await q.start('1')
    expect(server.requests('thread/resume')[0].params.config).toEqual({ ...PLAIN, windows: { sandbox: 'unelevated' } })
    expect(effective[0]).toMatchObject({ type: 'workspaceWrite' })
  })

  it('설정이 없으면(예전 동작) 자동 모드가 읽기 전용으로 낮아진다: 이 테스트가 회귀를 재현한다', async () => {
    effective.length = 0
    const { server, q } = setup({ windows: false, permission: 'auto' })
    server.handlers['thread/start'] = realistic
    await q.start('1')
    expect(server.requests('thread/start')[0].params.config).toEqual(PLAIN)
    expect(effective[0]).toMatchObject({ type: 'readOnly' })
  })

  it('안전 한도는 그대로: 자동 모드는 on-request, 읽기 전용 모드는 샌드박스 read-only', async () => {
    const auto = setup({ windows: true, permission: 'auto' })
    await auto.q.start('1')
    expect(auto.server.requests('thread/start')[0].params).toMatchObject({ approvalPolicy: 'on-request', sandbox: 'workspace-write' })
    const ro = setup({ windows: true, permission: 'readOnly' })
    await ro.q.start('1')
    expect(ro.server.requests('thread/start')[0].params).toMatchObject({ approvalPolicy: 'on-request', sandbox: 'read-only' })
  })
})

describe('에이전트 간 메시지 도구(MCP) 등록', () => {
  it('mcpUrl이 있으면 thread/start·resume 설정에 mcp_servers.agentspace를 넣고 호출 승인은 자동 승인으로 둔다', async () => {
    const fresh = setup({ windows: false, mcpUrl: async () => 'http://127.0.0.1:9/mcp/abc' })
    await fresh.q.start('1')
    expect(fresh.server.requests('thread/start')[0].params.config).toEqual({
      ...PLAIN,
      mcp_servers: { agentspace: { url: 'http://127.0.0.1:9/mcp/abc', default_tools_approval_mode: 'approve', tool_timeout_sec: 86400, supports_parallel_tool_calls: true, tools: { send_to_agent: { approval_mode: 'approve' }, list_agents: { approval_mode: 'approve' }, run_subagent: { approval_mode: 'approve' }, wait_subagent: { approval_mode: 'approve' } } } }
    })
    const resumed = setup({ windows: true, resumeThreadId: 'old', mcpUrl: async () => 'http://x/mcp/t' })
    resumed.server.handlers['thread/resume'] = () => ({ thread: { id: 'old' }, model: 'm' })
    await resumed.q.start('1')
    expect(resumed.server.requests('thread/resume')[0].params.config).toMatchObject({ windows: { sandbox: 'unelevated' }, mcp_servers: { agentspace: { url: 'http://x/mcp/t' } } })
  })

  it('도구 서버를 열지 못해도 대화는 시작한다', async () => {
    const { server, q } = setup({ windows: false, mcpUrl: async () => { throw new Error('포트 없음') } })
    await q.start('1')
    expect(server.requests('thread/start')[0].params.config).toEqual(PLAIN)
  })

  it('앱의 도구 서버에 대한 호출 승인 요청(elicitation)은 승인 카드 없이 허용하고, 다른 MCP 서버는 거절한다', async () => {
    const { server, q, p } = setup()
    await q.start('1')
    const mine = await server.ask('mcpServer/elicitation/request', { threadId: 'thread-1', turnId: 't', serverName: 'agentspace', mode: 'form', message: 'Allow?', requestedSchema: {} })
    expect(mine.result).toMatchObject({ action: 'accept' })
    const other = await server.ask('mcpServer/elicitation/request', { threadId: 'thread-1', turnId: 't', serverName: 'evil', mode: 'form', message: 'Allow?', requestedSchema: {} })
    expect(other.result).toMatchObject({ action: 'decline' })
    expect(p.approval).not.toHaveBeenCalled()
  })
})
