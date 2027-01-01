import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentEvent } from '../../core/agentEvent'
import { CodexRpc } from '../codex/rpc'
import { FakeAcpServer } from '../testing/fakeAcp'
import type { AgyPrompter } from './serverRequests'
import { AntigravityQuery } from './session'

function setup(opts: Partial<ConstructorParameters<typeof AntigravityQuery>[1]> = {}, prompter?: Partial<AgyPrompter>) {
  const server = new FakeAcpServer()
  const rpc = new CodexRpc(server, { jsonrpc: true, label: 'Antigravity' })
  const p: AgyPrompter = { approval: vi.fn(async () => ({ behavior: 'allow' as const, updatedInput: {} })), ...prompter }
  const q = new AntigravityQuery(rpc, { cwd: 'C:\\proj', ...opts }, p)
  const events: AgentEvent[] = []
  void (async () => {
    for await (const e of q) events.push(e)
  })()
  return { server, rpc, q, events, p }
}
const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0))
const permissionRequest = (kind: string, title = 'x') => ({
  sessionId: 'sess-1',
  toolCall: { toolCallId: 'tc1', title, kind, rawInput: { command: 'rm -rf build' } },
  options: [
    { optionId: 'a1', name: 'Allow once', kind: 'allow_once' },
    { optionId: 'a2', name: 'Always allow', kind: 'allow_always' },
    { optionId: 'r1', name: 'Reject', kind: 'reject_once' }
  ]
})

describe('AntigravityQuery 시작', () => {
  it('JSON-RPC 2.0으로 initialize → session/new 후 init 이벤트(세션 id, 현재 모델)', async () => {
    const { server, q, events } = setup()
    await q.start('1.0.0')
    expect(server.sent.every((m) => m.jsonrpc === '2.0')).toBe(true)
    expect(server.requests('initialize')[0].params).toMatchObject({ protocolVersion: 1, clientInfo: { name: 'agentspace', version: '1.0.0' } })
    expect(server.requests('session/new')[0].params).toEqual({ cwd: 'C:\\proj', mcpServers: [] })
    await flush()
    expect(events[0]).toEqual({ kind: 'init', sessionId: 'sess-1', model: 'gemini-fake' })
  })

  it('에이전트 간 메시지 도구(MCP)의 주소를 http MCP 서버로 등록한다', async () => {
    const { server, q } = setup({ mcpUrl: async () => 'http://127.0.0.1:1/mcp/abc' })
    await q.start('1')
    expect(server.requests('session/new')[0].params.mcpServers).toEqual([{ type: 'http', name: 'agentspace', url: 'http://127.0.0.1:1/mcp/abc', headers: [] }])
  })

  it('이전 세션이 있으면 session/resume으로 이어가고(기록 재생 없음), 기록이 없어 실패하면 새로 시작한다', async () => {
    const ok = setup({ resumeSessionId: 'old' })
    ok.server.handlers['session/resume'] = () => ({})
    await ok.q.start('1')
    expect(ok.server.requests('session/resume')[0].params).toMatchObject({ sessionId: 'old', cwd: 'C:\\proj' })
    expect(ok.server.requests('session/new')).toHaveLength(0)
    await flush()
    expect(ok.events[0]).toMatchObject({ kind: 'init', sessionId: 'old' })

    const missing = setup({ resumeSessionId: 'gone' })
    await missing.q.start('1')
    expect(missing.server.requests('session/new')).toHaveLength(1)
    await flush()
    expect(missing.events[0]).toMatchObject({ kind: 'init', sessionId: 'sess-1' })
  })

  it('resume을 지원하지 않으면 session/load로 이어가고, 기록 재생 중의 갱신은 대화로 내지 않는다', async () => {
    const { server, q, events } = setup({ resumeSessionId: 'old' })
    server.handlers['initialize'] = () => ({ protocolVersion: 1, agentCapabilities: { loadSession: true } })
    server.handlers['session/load'] = () => {
      server.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '지난 대화' } }, 'old')
      return {}
    }
    await q.start('1')
    expect(server.requests('session/load')[0].params).toMatchObject({ sessionId: 'old' })
    await flush()
    expect(events.map((e) => e.kind)).toEqual(['init'])
  })

  it('저장된 권한 모드·모델을 세션 시작 때 session/set_mode·set_model로 알린다(기본 모드·같은 모델이면 보내지 않는다)', async () => {
    const a = setup({ permission: 'accept-edits', model: 'gemini-other' })
    await a.q.start('1')
    expect(a.server.requests('session/set_mode')[0].params).toEqual({ sessionId: 'sess-1', modeId: 'accept-edits' })
    expect(a.server.requests('session/set_model')[0].params).toEqual({ sessionId: 'sess-1', modelId: 'gemini-other' })
    const b = setup({ permission: 'default', model: 'gemini-fake' })
    await b.q.start('1')
    expect(b.server.requests('session/set_mode')).toHaveLength(0)
    expect(b.server.requests('session/set_model')).toHaveLength(0)
  })
})

/** 실제 agy처럼 configOptions를 주는 서버: 모델을 바꾸면 강도가 모델의 값으로 바뀐다 */
function withConfig(server: FakeAcpServer, model = 'gemini-4-neon', effort = 'high') {
  const efforts: Record<string, string[]> = { 'gemini-4-neon': ['low', 'medium', 'high', 'xhigh'], 'gemini-3.1-pro': ['low', 'high'] }
  const state = { model, effort }
  const options = () => [
    { id: 'model', currentValue: state.model, options: Object.keys(efforts).map((value) => ({ value })) },
    { id: 'thought_level', currentValue: state.effort, options: efforts[state.model].map((value) => ({ value })) }
  ]
  server.handlers['session/new'] = () => ({ sessionId: 'sess-1', models: { currentModelId: `${state.model}-${state.effort}` }, configOptions: options() })
  server.handlers['session/set_config_option'] = (p) => {
    if (p.configId === 'model') {
      state.model = p.value
      if (!efforts[state.model].includes(state.effort)) state.effort = 'high'
    } else state.effort = p.value
    return { configOptions: options() }
  }
  return { state, options }
}
const configCalls = (s: FakeAcpServer) => s.requests('session/set_config_option').map((r) => [r.params.configId, r.params.value])

describe('AntigravityQuery 모델·추론 강도', () => {
  it('시작할 때 모델을 먼저, 강도를 나중에 적용하고 적용된 값을 init으로 알린다', async () => {
    const { server, q, events } = setup({ model: 'gemini-3.1-pro', effort: 'low' })
    withConfig(server)
    await q.start('1')
    await flush()
    expect(configCalls(server)).toEqual([['model', 'gemini-3.1-pro'], ['thought_level', 'low']])
    expect(events[0]).toEqual({ kind: 'init', sessionId: 'sess-1', model: 'gemini-3.1-pro', effort: 'low' })
  })

  it('실행 중 변경도 적용하고, 지원하지 않는 강도는 보내지 않고 agy의 값을 알린다', async () => {
    const { server, q, events } = setup()
    withConfig(server)
    await q.start('1')
    await q.setModel('gemini-3.1-pro', 'medium')
    await flush()
    expect(configCalls(server)).toEqual([['model', 'gemini-3.1-pro']])
    expect(events.at(-1)).toEqual({ kind: 'modelConfig', model: 'gemini-3.1-pro', effort: 'high' })
  })

  it('configOptions가 없는 서버에는 강도가 붙은 id로 set_model을 보낸다', async () => {
    const { server, q } = setup({ model: 'gemini-x', effort: 'low' })
    await q.start('1')
    expect(server.requests('session/set_model').map((r) => r.params.modelId)).toEqual(['gemini-x-low'])
  })
})

describe('AntigravityQuery 인증', () => {
  it('로그인되지 않은 계정의 session/new 오류(Authentication required)는 로그인 안내로 바꿔 시작 실패로 알린다', async () => {
    const { server, q } = setup()
    server.handlers['session/new'] = () => {
      throw new Error('Authentication required')
    }
    await expect(q.start('1')).rejects.toThrow('로그인이 필요합니다')
  })
})

describe('AntigravityQuery 턴', () => {
  it('startTurn은 session/prompt로 본문·첨부를 보내고, 응답이 끝나면 text 확정 뒤 result 이벤트를 낸다', async () => {
    const { server, q, events } = setup()
    await q.start('1')
    q.startTurn('그림 봐', [{ name: 'a.png', mime: 'image/png', data: 'AAAA' }])
    await flush()
    expect(server.requests('session/prompt')[0].params).toEqual({ sessionId: 'sess-1', prompt: [{ type: 'text', text: '그림 봐' }, { type: 'image', data: 'AAAA', mimeType: 'image/png' }] })
    server.hold.add('session/prompt')
    q.startTurn('두번째', [])
    await flush()
    server.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '답' } })
    server.release('session/prompt', { stopReason: 'end_turn' })
    await flush()
    await flush()
    expect(events.map((e) => e.kind)).toEqual(['init', 'result', 'delta', 'text', 'result'])
    expect(events.at(-2)).toEqual({ kind: 'text', text: '답' })
    expect(events.at(-1)).toEqual({ kind: 'result', ok: true, text: '', sessionId: 'sess-1' })
  })

  it('도구 호출·완료를 이벤트로 내고, 컨텍스트 사용량 갱신을 context 이벤트로 낸다', async () => {
    const { server, q, events } = setup()
    await q.start('1')
    server.hold.add('session/prompt')
    q.startTurn('a', [])
    await flush()
    server.update({ sessionUpdate: 'tool_call', toolCallId: 't1', title: 'ls', kind: 'execute', status: 'in_progress', rawInput: { command: 'ls' } })
    server.update({ sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed' })
    server.update({ sessionUpdate: 'usage_update', used: 500, size: 1000000 })
    server.release('session/prompt', { stopReason: 'end_turn' })
    await flush()
    await flush()
    expect(events.map((e) => e.kind)).toEqual(['init', 'tool', 'toolResult', 'context', 'result'])
  })

  it('다른 세션 id의 갱신은 무시한다', async () => {
    const { server, q, events } = setup()
    await q.start('1')
    server.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '남의 대화' } }, 'other')
    await flush()
    expect(events.map((e) => e.kind)).toEqual(['init'])
  })

  it('거절(refusal)·취소(cancelled)는 실패 결과로 끝낸다', async () => {
    const { server, q, events } = setup()
    await q.start('1')
    server.handlers['session/prompt'] = () => ({ stopReason: 'cancelled' })
    q.startTurn('a', [])
    await flush()
    await flush()
    expect(events.at(-1)).toMatchObject({ kind: 'result', ok: false })
  })

  it('인터럽트: 프롬프트를 보낸 뒤라면 session/cancel 알림, 보내기 전이면 보낸 직후 취소한다', async () => {
    const { server, q } = setup()
    await q.start('1')
    server.hold.add('session/prompt')
    q.startTurn('a', [])
    await flush()
    await q.interrupt()
    expect(server.notifications('session/cancel')[0].params).toEqual({ sessionId: 'sess-1' })

    const early = setup()
    const started = early.q.start('1')
    early.q.startTurn('b', [])
    await early.q.interrupt() // 시작 전
    await started
    await flush()
    await flush()
    expect(early.server.notifications('session/cancel')).toHaveLength(1)
  })

  it('턴 요청이 실패하면 실패 결과로 끝내 상태가 멈추지 않는다(인증 필요는 안내 문구)', async () => {
    const { server, q, events } = setup()
    await q.start('1')
    server.handlers['session/prompt'] = () => {
      throw new Error('Authentication required')
    }
    q.startTurn('a', [])
    await flush()
    await flush()
    expect(events.at(-1)).toMatchObject({ kind: 'result', ok: false })
    expect((events.at(-1) as { text: string }).text).toContain('로그인')
  })

  it('한도·쿼터 오류는 limitReached를 먼저 내고 실패 결과로 끝낸다', async () => {
    const { server, q, events } = setup()
    await q.start('1')
    server.handlers['session/prompt'] = () => {
      throw new Error('RESOURCE_EXHAUSTED: weekly quota exceeded')
    }
    q.startTurn('a', [])
    await flush()
    await flush()
    expect(events.map((e) => e.kind).slice(-2)).toEqual(['limitReached', 'result'])
  })

  it('모델·권한 변경은 연결된 세션에 바로 알린다', async () => {
    const { server, q } = setup()
    await q.start('1')
    await q.setModel('gemini-x')
    await q.setPermissionMode('plan')
    expect(server.requests('session/set_model').at(-1)?.params).toEqual({ sessionId: 'sess-1', modelId: 'gemini-x' })
    expect(server.requests('session/set_mode').at(-1)?.params).toEqual({ sessionId: 'sess-1', modeId: 'plan' })
    await q.setPermissionMode('default') // 기본으로 되돌리면 세션을 열었을 때의 모드로
    expect(server.requests('session/set_mode').at(-1)?.params).toEqual({ sessionId: 'sess-1', modeId: 'default' })
  })

  it('agy가 알려 준 슬래시 명령 목록을 보관한다', async () => {
    const { server, q } = setup()
    await q.start('1')
    server.update({ sessionUpdate: 'available_commands_update', availableCommands: [{ name: 'review', description: '검토', input: { hint: '<대상>' } }] })
    await flush()
    expect(q.listCommands()).toEqual([{ name: 'review', description: '검토', argumentHint: '<대상>' }])
  })
})

describe('AntigravityQuery 승인 요청', () => {
  it('허용은 allow_once, 항상 허용은 allow_always, 거부는 reject_once를 고른다. 승인 카드에는 앱 도구 이름·입력이 보인다', async () => {
    const approval = vi.fn()
    const { server, q } = setup({}, { approval })
    await q.start('1')
    approval.mockResolvedValueOnce({ behavior: 'allow', updatedInput: {} })
    expect((await server.ask('session/request_permission', permissionRequest('execute'))).result).toEqual({ outcome: { outcome: 'selected', optionId: 'a1' } })
    expect(approval).toHaveBeenLastCalledWith('Bash', { command: 'rm -rf build', description: 'x' }, { canAlways: true })
    approval.mockResolvedValueOnce({ behavior: 'allow', updatedInput: {}, updatedPermissions: [] })
    expect((await server.ask('session/request_permission', permissionRequest('execute'))).result.outcome.optionId).toBe('a2')
    approval.mockResolvedValueOnce({ behavior: 'deny', message: 'no' })
    expect((await server.ask('session/request_permission', permissionRequest('execute'))).result.outcome.optionId).toBe('r1')
  })

  it('거부할 선택지가 없으면 cancelled로 답한다', async () => {
    const { server, q } = setup({}, { approval: vi.fn(async () => ({ behavior: 'deny' as const, message: 'no' })) })
    await q.start('1')
    const res = await server.ask('session/request_permission', { toolCall: { toolCallId: 't', title: 'x', kind: 'execute' }, options: [{ optionId: 'a1', kind: 'allow_once', name: 'ok' }] })
    expect(res.result).toEqual({ outcome: { outcome: 'cancelled' } })
  })

  // 아래 형식은 실제 agy 1.6.2가 보낸 session/request_permission에서 옮겼다
  const agyRequest = (name: string, kind: string, title: string, rawInput: Record<string, unknown>) => ({
    sessionId: 'sess-1',
    toolCall: { sessionUpdate: 'tool_call', toolCallId: 'tc', name, args: rawInput, status: 'pending', kind, title, rawInput },
    options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }, { optionId: 'deny', name: 'Deny', kind: 'reject_once' }]
  })
  const lazy = (ServerName: string, ToolName: string) => agyRequest('call_mcp_tool', 'execute', `MCP Tool ${ToolName}`, { ServerName, ToolName, Arguments: { to: 'B', message: 'x' } })
  const eager = (name: string) => agyRequest(name, 'other', `Run ${name}`, { to: 'B', message: 'x', toolSummary: 's' })

  it.each([
    ['바로 부르는 send_to_agent', eager('mcp_agentspace_send_to_agent')],
    ['바로 부르는 list_agents', eager('mcp_agentspace_list_agents')],
    ['call_mcp_tool의 send_to_agent', lazy('agentspace', 'send_to_agent')],
    ['call_mcp_tool의 list_agents', lazy('agentspace', 'list_agents')]
  ])('앱의 메시지 도구는 묻지 않고 허용한다: %s', async (_n, request) => {
    const approval = vi.fn(async () => ({ behavior: 'deny' as const, message: 'no' }))
    const { server, q } = setup({}, { approval })
    await q.start('1')
    expect((await server.ask('session/request_permission', request)).result.outcome.optionId).toBe('allow')
    expect(approval).not.toHaveBeenCalled()
  })

  it.each([
    ['다른 서버의 같은 이름(call_mcp_tool)', lazy('other', 'send_to_agent')],
    ['다른 서버의 같은 이름(바로 부름)', eager('mcp_other_send_to_agent')],
    ['앱 서버의 다른 도구', lazy('agentspace', 'delete_all')],
    ['도구 이름이 든 명령 실행', agyRequest('run_command', 'execute', 'echo send_to_agent', { CommandLine: 'echo send_to_agent' })],
    ['제목만 agentspace인 편집', agyRequest('write_file', 'edit', 'agentspace send_to_agent', { TargetFile: 'a' })]
  ])('그 밖에는 사용자에게 묻는다: %s', async (_n, request) => {
    const approval = vi.fn(async () => ({ behavior: 'deny' as const, message: 'no' }))
    const { server, q } = setup({}, { approval })
    await q.start('1')
    expect((await server.ask('session/request_permission', request)).result.outcome.optionId).toBe('deny')
    expect(approval).toHaveBeenCalledTimes(1)
  })

  it('지원하지 않는 서버 요청은 오류로 답한다', async () => {
    const { server, q } = setup()
    await q.start('1')
    const res = await server.ask('fs/read_text_file', { path: 'x' })
    expect(res.error?.message).toContain('지원하지 않는')
  })
})

describe('AntigravityQuery 종료', () => {
  it('close는 이벤트 스트림과 연결을 끝낸다', async () => {
    const { server, q, events } = setup()
    await q.start('1')
    q.close()
    expect(server.closed).toBe(true)
    server.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '늦은 응답' } })
    await flush()
    expect(events.map((e) => e.kind)).toEqual(['init'])
  })
})

describe('AntigravityQuery 서브에이전트: 한 번의 scan에 지시·응답·끝 알림이 모두 있는 경우', () => {
  const dirs: string[] = []
  afterEach(() => dirs.splice(0).forEach((d) => fs.rmSync(d, { recursive: true, force: true })))

  /** agy가 계정 폴더에 남기는 형식의 기록 */
  function fakeBrain() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-brain-'))
    dirs.push(root)
    const write = (conv: string, file: string, value: string, flag = 'w'): void => {
      const p = path.join(root, conv, '.system_generated', file)
      fs.mkdirSync(path.dirname(p), { recursive: true })
      fs.writeFileSync(p, value, { flag })
    }
    const message = (to: string, file: string, at: number, body: object): void => write(to, `messages/${file}.json`, JSON.stringify({ timestamp: `2026-01-01T00:00:0${at}.000000000Z`, ...body }))
    return {
      root,
      spawn: (parent: string, child: string): void => write(parent, `subagents/${child}.json`, JSON.stringify({ subagentDescriptor: { typeName: 'self', role: child } })),
      instruct: (from: string, to: string, text: string, at: number, file = `i${at}`): void => message(to, file, at, { sender: from, content: text }),
      answer: (conv: string, text: string): void => write(conv, 'logs/transcript.jsonl', JSON.stringify({ type: 'PLANNER_RESPONSE', content: text }) + '\n', 'a'),
      idle: (parent: string, child: string, last: string, at: number): void =>
        message(parent, `n${at}`, at, { sender: 'system', content: `Subagent ${child} has gone idle. This was the subagent's most recent response: ${last}`, sourceMetadata: { conversationId: child } })
    }
  }

  /** 턴 하나 동안 기록을 쓰고 끝낸다(주기 scan 전에 끝나 한 번에 읽힌다). 서브 관련 이벤트만 '종류:서브:본문'으로 */
  async function turn(brain: ReturnType<typeof fakeBrain>, write: () => void, opts: { resumeSessionId?: string } = {}): Promise<string[]> {
    const { server, q, events } = setup({ brainDir: brain.root, ...opts })
    server.handlers['session/resume'] = () => ({})
    await q.start('1')
    server.hold.add('session/prompt')
    q.startTurn('일해', [])
    await flush()
    write()
    server.release('session/prompt', { stopReason: 'end_turn' })
    await flush()
    await flush()
    q.close()
    return events.flatMap((e) => (e.kind === 'subagent' ? [`${e.phase}:${e.id}`] : e.kind === 'peer' || e.kind === 'text' ? [`${e.kind}:${e.sub}:${e.text}`] : []))
  }

  it('지시 → 응답 → 끝 순서이고 끝난 서브를 다시 시작하지 않는다', async () => {
    const brain = fakeBrain()
    const events = await turn(brain, () => {
      brain.spawn('sess-1', 's1')
      brain.instruct('sess-1', 's1', 'TASK', 1)
      brain.answer('s1', 'DONE')
      brain.idle('sess-1', 's1', 'DONE', 2)
    })
    expect(events).toEqual(['started:s1', 'peer:s1:TASK', 'text:s1:DONE', 'peer:undefined:DONE', 'ended:s1'])
  })

  it('중첩 서브도 각자 지시 → 응답 → 끝 순서이고 깊은 쪽부터 끝난다', async () => {
    const brain = fakeBrain()
    const events = await turn(brain, () => {
      brain.spawn('sess-1', 's1')
      brain.spawn('s1', 's2')
      brain.instruct('sess-1', 's1', 'ONE', 1)
      brain.instruct('s1', 's2', 'TWO', 2)
      brain.answer('s2', 'DONE2')
      brain.idle('s1', 's2', 'DONE2', 3)
      brain.answer('s1', 'DONE1')
      brain.idle('sess-1', 's1', 'DONE1', 4)
    })
    expect(events).toEqual(['started:s1', 'started:s2', 'peer:s1:ONE', 'text:s1:DONE1', 'peer:s2:TWO', 'text:s2:DONE2', 'peer:s1:DONE2', 'ended:s2', 'peer:undefined:DONE1', 'ended:s1'])
  })

  it('같은 서브에 지시가 두 번 오면 파일 이름과 상관없이 보낸 순서로 내고, 마지막 응답으로 한 번만 끝낸다', async () => {
    const brain = fakeBrain()
    const events = await turn(brain, () => {
      brain.spawn('sess-1', 's1')
      brain.instruct('sess-1', 's1', 'FIRST', 1, 'z')
      brain.answer('s1', 'A')
      brain.idle('sess-1', 's1', 'A', 2)
      brain.instruct('sess-1', 's1', 'SECOND', 3, 'a')
      brain.answer('s1', 'B')
      brain.idle('sess-1', 's1', 'B', 4)
    })
    expect(events).toEqual(['started:s1', 'peer:s1:FIRST', 'peer:s1:SECOND', 'text:s1:A', 'text:s1:B', 'peer:undefined:A', 'peer:undefined:B', 'ended:s1'])
  })

  it('이어 연 세션의 지난 기록은 내지 않고, 새 지시만 같은 순서로 낸다', async () => {
    const brain = fakeBrain()
    brain.spawn('old', 's1')
    brain.instruct('old', 's1', 'PAST', 1)
    brain.answer('s1', 'PAST_DONE')
    brain.idle('old', 's1', 'PAST_DONE', 2)
    const events = await turn(
      brain,
      () => {
        brain.instruct('old', 's1', 'NEW', 3)
        brain.answer('s1', 'NEW_DONE')
        brain.idle('old', 's1', 'NEW_DONE', 4)
      },
      { resumeSessionId: 'old' }
    )
    expect(events).toEqual(['started:s1', 'peer:s1:NEW', 'text:s1:NEW_DONE', 'peer:undefined:NEW_DONE', 'ended:s1'])
  })
})
