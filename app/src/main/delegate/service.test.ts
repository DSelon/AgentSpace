import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS } from '../../shared/types'

/** 가짜 claude: 입력마다 init(첫 번째)·답·result를 낸다 */
/** 실제 CLI의 supportedModels처럼 별칭마다 자동 모드 지원 */
const ALIASES = ['opus', 'sonnet', 'fable', 'haiku'].map((value) => ({ value, supportsAutoMode: true }))
const claude: { options: any[]; model: string; answer: string; /** 있으면 답 대신 합성 오류 메시지(실제 CLI 모양) */ error?: string; supported: () => Promise<any[]>; setMode: (mode: string) => Promise<void> } = { options: [], model: 'claude-opus-5-6', answer: 'CLAUDE-ANSWER', supported: async () => ALIASES, setMode: async () => undefined }
vi.mock('@anthropic-ai/claude-agent-sdk', async (orig) => ({
  ...(await orig<typeof import('@anthropic-ai/claude-agent-sdk')>()),
  query: ({ prompt, options }: { prompt: AsyncIterable<unknown>; options: any }) => {
    claude.options.push(options)
    const gen = (async function* () {
      for await (const _ of prompt) {
        yield { type: 'system', subtype: 'init', session_id: options.resume ?? `claude-sess-${claude.options.length}`, model: claude.model }
        yield { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: claude.answer }], ...(claude.error ? { model: '<synthetic>' } : {}) }, parent_tool_use_id: null, ...(claude.error ? { error: claude.error } : {}) }
        yield { type: 'result', subtype: 'success', is_error: !!claude.error, result: claude.answer }
      }
    })()
    return Object.assign(gen, { close: () => undefined, interrupt: async () => undefined, getContextUsage: async () => ({}), supportedModels: () => claude.supported(), setPermissionMode: (mode: string) => claude.setMode(mode), setModel: async () => undefined })
  }
}))

const { AgentManager } = await import('../agentManager')
const { ClaudeAccountService } = await import('../claude/accountService')
const { AntigravityAccountService } = await import('../antigravity/accountService')
const { CodexAccountService } = await import('../codex/accountService')
const { CodexRpc } = await import('../codex/rpc')
const { Store } = await import('../store')
const { FakeAcpServer } = await import('../testing/fakeAcp')
const { FakeCodexServer } = await import('../testing/fakeCodex')
type Codex = InstanceType<typeof FakeCodexServer>
type Acp = InstanceType<typeof FakeAcpServer>

const managers: InstanceType<typeof AgentManager>[] = []
const flush = async (): Promise<void> => {
  for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0))
}
afterEach(() => {
  vi.useRealTimers()
  managers.splice(0).forEach((m) => m.shutdown())
  claude.options = []
  claude.error = undefined
  claude.answer = 'CLAUDE-ANSWER'
  claude.model = 'claude-opus-5-6'
  claude.supported = async () => ALIASES
  claude.setMode = async () => undefined
})

/** 메인 에이전트 m(Claude)과 agy 에이전트 g, 세 AI의 계정과 가짜 서버 */
async function setup(o: { codexAnswer?: boolean; agyAnswer?: boolean; agyModes?: string[]; setModeFails?: boolean } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dlg-'))
  const project = path.join(dir, 'proj')
  fs.mkdirSync(project)
  const store = new Store(path.join(dir, 'state.json'))
  store.data.projects = [project]
  store.data.currentProject = project
  store.data.settings = { ...DEFAULT_SETTINGS }
  const account = (id: string) => ({ id, name: id, configDir: path.join(dir, id), loggedIn: true })
  store.data.accounts = [account('c1')]
  store.data.activeAccountId = 'c1'
  store.data.codexAccounts = [account('x1')]
  store.data.activeCodexAccountId = 'x1'
  store.data.antigravityAccounts = [account('g1')]
  store.data.activeAntigravityAccountId = 'g1'
  store.data.agents[project] = [
    { id: 'm', name: '메인', provider: 'claude', items: [] },
    { id: 'g', name: '안티', provider: 'antigravity', items: [] }
  ]

  const codexServers: Codex[] = []
  let threads = 0
  const connectCodex = (env: NodeJS.ProcessEnv): InstanceType<typeof CodexRpc> => {
    const s = new FakeCodexServer(env)
    const n = codexServers.push(s)
    s.handlers['thread/start'] = (p: any) => ({ thread: { id: `thread-${++threads}` }, model: p.model })
    s.handlers['thread/resume'] = (p: any) => ({ thread: { id: p.threadId }, model: p.model })
    s.handlers['turn/start'] = (p: any) => {
      if (o.codexAnswer !== false) setTimeout(() => {
        s.notify('item/completed', { threadId: p.threadId, turnId: 'turn-1', item: { type: 'agentMessage', id: `msg-${n}`, text: `CODEX-ANSWER-${n}` } })
        s.notify('turn/completed', { threadId: p.threadId, turn: { id: 'turn-1', status: 'completed' } })
      }, 5)
      return { turn: { id: 'turn-1' } }
    }
    return new CodexRpc(s)
  }
  const agyServers: Acp[] = []
  const agy = new AntigravityAccountService(store, path.join(dir, 'agy'), {
    run: async () => ({ code: 0, stdout: '', stderr: '' }),
    resolve: () => 'agy',
    realHome: path.join(dir, 'home'),
    transport: (args, env) => {
      const s = new FakeAcpServer(args, env)
      agyServers.push(s)
      if (o.agyModes) s.handlers['session/new'] = () => ({ sessionId: s.sessionId, modes: { currentModeId: 'default', availableModes: o.agyModes!.map((id) => ({ id })) } })
      if (o.setModeFails) s.handlers['session/set_mode'] = () => { throw new Error('실패') }
      if (o.agyAnswer === false) s.hold.add('session/prompt')
      else s.handlers['session/prompt'] = () => {
        s.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'AGY-ANSWER' } })
        return { stopReason: 'end_turn' }
      }
      return s
    }
  })
  const codex = new CodexAccountService(store, path.join(dir, 'codex'), { openUrl: () => undefined, connect: connectCodex })
  const files = { onToolStart: vi.fn(), onToolEnd: vi.fn(), clearAgent: vi.fn() }
  const notify = { snapshot: vi.fn(), push: vi.fn() }
  const hub = { urlFor: vi.fn(async () => 'http://127.0.0.1:1/mcp/tok'), forget: vi.fn(), close: vi.fn() }
  const mgr = new AgentManager(store, new ClaudeAccountService(store, path.join(dir, 'claude')), files as never, notify, codex, connectCodex, hub, agy, (a, cwd, extra) => agy.connect(a, cwd, extra))
  managers.push(mgr)
  mgr.setCodexModels([{ id: 'gpt-6-luna', name: 'Luna 6', efforts: ['low', 'high'], defaultEffort: 'low', isDefault: true }])
  mgr.setAntigravityModels([{ id: 'gemini-helium', name: 'Helium', efforts: ['medium', 'high'], defaultEffort: 'medium' }])
  // 실제처럼 호출자의 세션이 열려 있고, 적용된 권한 모드가 확인된 상태
  for (const agent of store.agentsOf(project)) mgr['runner'].start({ project, agent })
  await vi.waitFor(() => expect(agyServers[0]?.requests('session/new')).toHaveLength(1))
  for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0))
  const tools = mgr['tools']
  const run = (from: string, args: Record<string, unknown>, call = {}) => tools.run(from, args as never, call)
  const subs = () => mgr.metas(project)[0].subagents
  const talk = (id: string) => mgr.items(id).map((i) => [i.kind, i.tool ?? i.text, i.from])
  const sessionOf = (text: string): string => /세션: (run-\w+)/.exec(text)![1]
  return { dir, project, store, mgr, tools, run, subs, talk, sessionOf, codexServers, agyServers, files, hub }
}

const codexArgs = { ai: 'codex', model: 'Luna 6', prompt: '검수해 주세요', role: 'reviewer' }

describe('run_subagent: 세 AI를 서브로 실행', () => {
  it('Codex: 서브 목록·지시·전송 카드·호출자의 보고 말풍선·결과 글, 끝나면 프로세스를 닫는다', async () => {
    const t = await setup()
    const r = await t.run('m', codexArgs)
    expect(r.ok).toBe(true)
    expect(r.text).toMatch(/^상태: 완료\n세션: run-\w+\nAI: Codex · 모델: Luna 6 · 강도: low\n\nCODEX-ANSWER-1$/)
    const id = t.sessionOf(r.text)
    expect(t.subs()).toEqual([{ id, description: '검수해 주세요', type: 'reviewer', provider: 'codex', status: 'completed', parentId: undefined, model: 'gpt-6-luna', effort: 'low' }])
    // 흰 말풍선은 전송 카드가 대신한다
    expect(t.talk(id)).toEqual([['peer', '검수해 주세요', '메인'], ['tool', 'send_message', undefined]])
    expect(t.mgr.items(id)[1].input).toEqual({ target: '메인', message: 'CODEX-ANSWER-1' })
    expect(t.mgr.items('m').map((i) => [i.kind, i.text, i.from, i.fromProvider])).toEqual([['peer', 'CODEX-ANSWER-1', 'reviewer', 'codex']])
    expect(t.codexServers[0].closed).toBe(true)
    expect(t.hub.forget).toHaveBeenCalledWith(id)
    expect(t.codexServers[0].requests('thread/start')[0].params).toMatchObject({ model: 'gpt-6-luna', approvalPolicy: 'on-request', sandbox: 'workspace-write' })
    expect(t.codexServers[0].requests('thread/start')[0].params.config.mcp_servers.agentspace).toMatchObject({ tool_timeout_sec: 86400, supports_parallel_tool_calls: true })
  })

  it('Antigravity와 Claude도 같은 모양으로 실행한다. Claude는 첫 메시지를 보낸 뒤 init을 확인한다', async () => {
    const t = await setup()
    const a = await t.run('m', { ai: 'antigravity', model: 'Helium', effort: 'high', prompt: '안티 일' })
    expect(a.text).toContain('AI: Antigravity · 모델: Helium · 강도: high\n\nAGY-ANSWER')
    const c = await t.run('m', { ai: 'claude', model: 'Opus 5.6', prompt: '클로드 일' })
    expect(c.text).toContain('AI: Claude Code · 모델: Opus 5.6 · 강도: medium\n\nCLAUDE-ANSWER')
    expect(t.subs().map((s) => [s.type, s.provider, s.status])).toEqual([['Antigravity', 'antigravity', 'completed'], ['Claude Code', 'claude', 'completed']])
    expect(claude.options[0].allowedTools).toContain('mcp__agentspace__run_subagent')
  })

  it('Claude의 실행 오류는 서브 창과 결과 글에 한 번만 남고, 구독 사용 불가는 계정에 남긴다', async () => {
    const t = await setup()
    claude.error = 'oauth_org_not_allowed'
    claude.answer = "Claude Code can't use your Claude subscription"
    const r = await t.run('m', { ai: 'claude', model: 'Opus 5.6', prompt: '클로드 일' })
    const id = t.sessionOf(r.text)
    const message = t.mgr.items(id).at(-1)!.text
    expect(t.talk(id).map((i) => i[0])).toEqual(['peer', 'system'])
    expect(message).toMatch(/^실행 실패: c1 계정의 Claude 구독을 사용할 수 없습니다/)
    expect(r.ok).toBe(false)
    expect(r.text.split('\n\n').slice(1)).toEqual([message.replace('실행 실패: ', '')])
    expect(t.store.data.accounts[0].subscriptionBlockedAt).toBeDefined()
    expect(t.mgr.items('m')).toEqual([])
  })

  it('role_file은 앱이 읽어 지시 앞에 붙이고, 말풍선에는 경로만 남긴다', async () => {
    const t = await setup()
    fs.writeFileSync(path.join(t.project, 'role.md'), '역할 지침 본문')
    const r = await t.run('m', { ...codexArgs, role_file: 'role.md' })
    expect(t.talk(t.sessionOf(r.text))[0]).toEqual(['peer', '검수해 주세요\n\n(역할 지침: role.md)', '메인'])
    expect(t.codexServers[0].requests('turn/start')[0].params.input[0].text).toBe('역할 지침 본문\n\n검수해 주세요')
  })

  it('시작 못 한 호출은 서브도 프로세스도 남기지 않는다', async () => {
    const t = await setup()
    const cases: [Record<string, unknown>, string][] = [
      [{ ...codexArgs, model: undefined }, 'model이 필요합니다'],
      [{ ...codexArgs, prompt: '  ' }, 'prompt가 비어'],
      [{ ...codexArgs, model: 'gpt-9' }, 'Luna 6'],
      [{ ...codexArgs, role_file: '../x.md' }, '프로젝트 폴더 밖'],
      [{ ...codexArgs, role_file: 'none.md' }, '지침 파일이 없습니다'],
      [{ ...codexArgs, session: 'run-none' }, '찾을 수 없습니다']
    ]
    for (const [args, message] of cases) {
      const r = await t.run('m', args)
      expect([r.ok, r.text]).toEqual([false, expect.stringContaining(message)])
    }
    t.store.data.codexAccounts![0].limitedUntil = Date.now() + 3600_000
    expect((await t.run('m', codexArgs)).text).toContain('한도')
    t.store.data.codexAccounts![0] = { ...t.store.data.codexAccounts![0], limitedUntil: undefined, loggedIn: false }
    expect((await t.run('m', codexArgs)).text).toContain('로그인')
    expect(t.codexServers).toHaveLength(0)
    expect(t.subs()).toEqual([])
  })

  it('실제 모델이 다르면 서브 없이 오류(대체 금지)', async () => {
    const t = await setup()
    claude.model = 'claude-opus-5-5'
    const r = await t.run('m', { ai: 'claude', model: 'Opus 5.6', prompt: 'x' })
    expect(r).toEqual({ ok: false, text: expect.stringContaining('Opus 5.5') })
    expect(t.subs()).toEqual([])
    expect(t.mgr.items('m')).toEqual([])
  })

  it('이어 쓰기: 같은 서브에 지시를 더하고, 새 턴이 지웠으면 같은 id로 다시 만든다. 이어 열지 못하면 오류', async () => {
    const t = await setup()
    const first = t.sessionOf((await t.run('m', codexArgs)).text)
    const r = await t.run('m', { ai: 'codex', prompt: '다시', session: first })
    expect(t.sessionOf(r.text)).toBe(first)
    expect(t.codexServers[1].requests('thread/resume')[0].params.threadId).toBe('thread-1')
    expect(t.subs().map((s) => s.id)).toEqual([first])
    // 가짜 서버에는 rollout 파일이 없어 '기록을 옮기지 못함' 안내가 붙는다
    expect(t.talk(first).filter((i) => i[0] !== 'system').map((i) => i[1])).toEqual(['검수해 주세요', 'send_message', '다시', 'send_message'])
    t.mgr['subs'].clearSubagents('m', true)
    await t.run('m', { ai: 'codex', prompt: '셋째', session: first })
    expect(t.subs().map((s) => [s.id, s.type])).toEqual([[first, 'reviewer']])
    expect((await t.run('m', { ai: 'claude', prompt: 'x', session: first })).text).toContain('Codex의 것')
    // 이어 열기에 실패해 새 thread가 열리면 실행하지 않는다
    const connect = t.mgr['codex']['connect']
    t.mgr['codex']['connect'] = (env: NodeJS.ProcessEnv, cwd: string) => {
      const rpc = connect(env, cwd)
      delete t.codexServers.at(-1)!.handlers['thread/resume']
      return rpc
    }
    const delegator = t.mgr['delegator']['d']
    const create = delegator.createAdapter
    delegator.createAdapter = (p, h) => Object.assign(create(p, h), { connect: t.mgr['codex']['connect'] })
    const before = t.talk(first).length
    expect((await t.run('m', { ai: 'codex', prompt: '넷째', session: first })).text).toContain('이어 열 수 없습니다')
    expect(t.talk(first)).toHaveLength(before)
  })

  it('동시에 2개를 실행하고, 실행 중인 세션은 다시 부를 수 없다', async () => {
    const t = await setup({ codexAnswer: false })
    const a = await t.run('m', { ...codexArgs, background: true })
    const b = await t.run('m', { ...codexArgs, role: 'worker', background: true })
    expect([a.text, b.text].every((x) => x.startsWith('상태: 실행 중'))).toBe(true)
    expect(t.subs().map((s) => [s.type, s.status])).toEqual([['reviewer', 'running'], ['worker', 'running']])
    expect((await t.run('m', { ai: 'codex', prompt: 'x', session: t.sessionOf(a.text) })).text).toContain('실행 중입니다')
  })

  it('background: 호출자의 턴이 끝나거나 새로 시작해도 작업 중이고, wait_subagent로 결과를 여러 번 받는다', async () => {
    const t = await setup({ codexAnswer: false })
    const id = t.sessionOf((await t.run('m', { ...codexArgs, background: true })).text)
    t.mgr['subs'].stopSubagents('m', true)
    t.mgr['subs'].clearSubagents('m', true)
    expect(t.subs().map((s) => s.status)).toEqual(['running'])
    const waiting = t.tools.wait('m', id, {})
    const server = t.codexServers[0]
    server.notify('item/completed', { threadId: 'thread-1', turnId: 'turn-1', item: { type: 'agentMessage', id: 'a', text: 'LATE' } })
    server.notify('turn/completed', { threadId: 'thread-1', turn: { id: 'turn-1', status: 'completed' } })
    expect((await waiting).text).toMatch(/상태: 완료[\s\S]*LATE$/)
    expect((await t.tools.wait('m', id, {})).text).toMatch(/LATE$/)
    expect((await t.tools.wait('g', id, {})).ok).toBe(false)
  })

  it('agy가 부르면 150초마다 "실행 중"을 돌려주고 실행은 계속된다. 호출이 끊겨도 마찬가지', async () => {
    const t = await setup({ codexAnswer: false })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const call = t.run('g', codexArgs)
    await vi.advanceTimersByTimeAsync(149_000)
    let settled = false
    void call.then(() => (settled = true))
    await vi.advanceTimersByTimeAsync(0)
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(1_500)
    const r = await call
    expect(r.text).toContain('wait_subagent(session: "run-')
    const id = t.sessionOf(r.text)
    const abort = new AbortController()
    const waiting = t.tools.wait('g', id, { signal: abort.signal })
    abort.abort()
    expect((await waiting).text).toContain('상태: 실행 중')
    expect(t.mgr.metas(t.project)[1].subagents.map((s) => s.status)).toEqual(['running'])
  })
})

describe('권한·승인·중단·중첩', () => {
  it('호출자의 권한으로 맞추고, 실행 중 바뀌면 다시 맞춘다. 승인 요청은 호출자 창에 역할 이름과 함께 올라간다', async () => {
    const t = await setup({ codexAnswer: false })
    t.mgr.update('m', { permission: 'plan' })
    await t.run('m', { ...codexArgs, background: true })
    const server = t.codexServers[0]
    expect(server.requests('thread/start')[0].params).toMatchObject({ sandbox: 'read-only' })
    t.mgr.update('m', { permission: 'default' })
    await vi.waitFor(() => expect(t.mgr['delegator']['runs'].values().next().value!.record.permissionSetting).toBe('default'))
    const answer = server.ask('item/commandExecution/requestApproval', { command: 'rm x' })
    await vi.waitFor(() => expect(t.mgr.metas(t.project)[0].approvals).toHaveLength(1))
    const [req] = t.mgr.metas(t.project)[0].approvals!
    expect(req).toMatchObject({ tool: 'Bash', from: 'reviewer' })
    t.mgr.answerApproval('m', req.id, 'allow')
    expect((await answer).result).toEqual({ decision: 'accept' })
  })

  it('역할 파일을 읽는 동안 호출자가 권한 모드를 낮추면 낮춘 모드로 연다', async () => {
    const t = await setup()
    fs.writeFileSync(path.join(t.project, 'role.md'), '역할')
    const pending = t.run('m', { ...codexArgs, role_file: 'role.md' })
    expect(t.codexServers).toHaveLength(0) // 아직 파일을 읽는 중
    t.mgr.update('m', { permission: 'plan' })
    await pending
    expect(t.codexServers[0].requests('thread/start')[0].params).toMatchObject({ sandbox: 'read-only' })
  })

  it('실행 중 한도에 도달하면 초기화 시각을 담은 오류이고, 계정을 바꾸거나 한도 표시를 하지 않는다', async () => {
    const t = await setup({ codexAnswer: false })
    t.store.data.codexAccounts!.push({ ...t.store.data.codexAccounts![0], id: 'x2' })
    const pending = t.run('m', codexArgs)
    await vi.waitFor(() => expect(t.codexServers[0]?.requests('turn/start')).toHaveLength(1))
    const server = t.codexServers[0]
    const resetsAt = Math.floor(Date.now() / 1000) + 3600
    server.notify('account/rateLimits/updated', { rateLimits: { primary: { usedPercent: 100, windowDurationMins: 300, resetsAt }, secondary: { usedPercent: 10, windowDurationMins: 10080, resetsAt: resetsAt + 80000 } } })
    server.notify('turn/completed', { threadId: 'thread-1', turn: { id: 'turn-1', status: 'failed', error: { message: '한도', codexErrorInfo: 'usageLimitExceeded' } } })
    const r = await pending
    expect([r.ok, r.text]).toEqual([false, expect.stringContaining('다른 계정·모델로 바꾸지 않았습니다')])
    expect(r.text).toContain('초기화 예정')
    expect(t.store.data.activeCodexAccountId).toBe('x1')
    expect(t.store.data.codexAccounts![0].limitedUntil).toBeUndefined()
    expect(t.codexServers).toHaveLength(1)
    expect(t.subs()[0].status).toBe('failed')
  })

  it('호출자를 중단하면 실행과 그 승인 요청을 멈추고, 삭제하면 서브·세션도 없앤다', async () => {
    const t = await setup({ codexAnswer: false })
    const pending = t.run('m', codexArgs)
    await vi.waitFor(() => expect(t.subs()).toHaveLength(1))
    void t.codexServers[0].ask('item/commandExecution/requestApproval', { command: 'rm x' })
    await vi.waitFor(() => expect(t.mgr.metas(t.project)[0].approvals).toHaveLength(1))
    t.mgr.stop('m')
    const r = await pending
    expect([r.ok, r.text]).toEqual([false, expect.stringContaining('상태: 중단')])
    expect(t.codexServers[0].closed).toBe(true)
    expect(t.mgr.metas(t.project)[0].approvals).toHaveLength(0)
    expect(t.subs()[0].status).toBe('stopped')
    expect(t.talk(t.subs()[0].id).at(-1)).toEqual(['system', '작업을 중단했습니다.', undefined])
    t.mgr.delete('m')
    expect(t.mgr['delegator']['runs'].size).toBe(0)
  })

  it('피호출 AI의 계정이 바뀌면 그 AI의 실행만 멈춘다', async () => {
    const t = await setup({ codexAnswer: false })
    await t.run('m', { ...codexArgs, background: true })
    t.mgr.restartAll('claude')
    expect(t.subs()[0].status).toBe('running')
    t.mgr.restartAll('codex')
    await vi.waitFor(() => expect(t.subs()[0].status).toBe('stopped'))
  })

  it('도구로 부른 서브가 다시 부르면 그 서브의 자식이고 3단계까지다. 메시지 도구는 메인 에이전트 이름으로 동작한다', async () => {
    const t = await setup({ codexAnswer: false })
    const one = t.sessionOf((await t.run('m', { ...codexArgs, role: 'one', background: true })).text)
    const two = t.sessionOf((await t.run(one, { ...codexArgs, role: 'two', background: true })).text)
    const three = t.sessionOf((await t.run(two, { ...codexArgs, role: 'three', background: true })).text)
    expect((await t.run(three, codexArgs)).text).toContain('3단계')
    expect(t.subs().map((s) => [s.type, s.parentId])).toEqual([['one', undefined], ['two', one], ['three', two]])
    expect(t.talk(two)[0]).toEqual(['peer', '검수해 주세요', 'one'])
    expect(t.tools.list(two).text).toContain('메인 (Claude Code, idle) (나)')
    t.mgr.stop('m')
    await vi.waitFor(() => expect(t.subs().map((s) => s.status)).toEqual(['stopped', 'stopped', 'stopped']))
  })

  it('Claude 내장 서브(orchestrator)가 부르면 그 서브의 자식이고, 보고는 그 서브 창에 간다', async () => {
    const t = await setup()
    const subs = t.mgr['subs']
    subs.onSubagent('m', { kind: 'subagent', phase: 'started', id: 'orch', type: 'orchestrator', description: 'd', toolUseId: 'toolu_orch' }, '메인')
    t.mgr['delegator'].noteCall('toolu_run', 'orch')
    const r = await t.run('m', codexArgs, { toolUseId: 'toolu_run' })
    const id = t.sessionOf(r.text)
    expect(t.subs().map((s) => [s.type, s.parentId])).toEqual([['orchestrator', undefined], ['reviewer', 'orch']])
    expect(t.talk(id)[0]).toEqual(['peer', '검수해 주세요', 'orchestrator'])
    expect(t.mgr.items('orch').map((i) => [i.kind, i.text, i.from, i.fromProvider])).toEqual([['peer', 'CODEX-ANSWER-1', 'reviewer', 'codex']])
    expect(t.mgr.items('m')).toEqual([])
  })

  it('도구로 부른 서브의 도구 호출·내장 서브는 그 서브 아래에 남고, 파일 기록은 호출자의 서브로 남긴다', async () => {
    const t = await setup({ codexAnswer: false })
    const id = t.sessionOf((await t.run('m', { ...codexArgs, background: true })).text)
    const server = t.codexServers[0]
    server.notify('item/started', { threadId: 'thread-1', turnId: 'turn-1', item: { type: 'commandExecution', id: 'cmd-1', command: 'echo hi', status: 'inProgress' } })
    await vi.waitFor(() => expect(t.talk(id)).toHaveLength(2))
    expect(t.files.onToolStart).toHaveBeenCalledWith(t.project, expect.objectContaining({ id: 'm' }), 'Bash', expect.anything(), 'cmd-1', id)
    t.mgr['subs'].onSubagent(id, { kind: 'subagent', phase: 'started', id: 'child', type: 'Explore', description: 'd', toolUseId: 'toolu_child' }, 'reviewer')
    expect(t.subs().map((s) => [s.id, s.parentId, s.provider])).toEqual([[id, undefined, 'codex'], ['child', id, 'codex']])
    t.mgr.stop('m')
    await vi.waitFor(() => expect(t.subs().map((s) => s.status)).toEqual(['stopped', 'stopped']))
    expect(t.files.onToolEnd).toHaveBeenCalledWith('cmd-1', false)
  })
})

describe('호출자가 실제로 가진 권한보다 넓게 주지 않는다', () => {
  const policy = (server: Codex): unknown => server.requests('thread/start')[0].params.approvalPolicy + ' ' + server.requests('thread/start')[0].params.sandbox
  const claudeMode = (): unknown => claude.options.at(-1).permissionMode

  it('Claude: 자동을 지원하지 않는 모델이면 수동으로 계산하고, 지원을 확인하기 전에도 수동이다', async () => {
    let t = await setup()
    await t.run('m', codexArgs)
    expect(policy(t.codexServers[0])).toBe('on-request workspace-write') // 지원 확인: 자동
    claude.supported = async () => [{ value: 'opus', supportsAutoMode: false }]
    t = await setup()
    await t.run('m', codexArgs)
    expect(policy(t.codexServers[0])).toBe('untrusted workspace-write')
    await t.run('m', { ai: 'claude', model: 'opus', prompt: 'x' })
    expect(claudeMode()).toBe('default')
    claude.supported = () => new Promise(() => undefined)
    t = await setup()
    await t.run('m', codexArgs)
    expect(policy(t.codexServers[0])).toBe('untrusted workspace-write')
  })

  it('Claude: 호출 시점에 CLI가 알려 준 모드가 더 좁으면 그것을 따른다', async () => {
    const t = await setup()
    t.mgr['delegator'].noteCall('toolu_plan', undefined, 'plan')
    await t.run('m', codexArgs, { toolUseId: 'toolu_plan' })
    expect(policy(t.codexServers[0])).toBe('on-request read-only')
    t.mgr['delegator'].noteCall('toolu_wide', undefined, 'bypassPermissions')
    t.mgr.update('m', { permission: 'default' })
    await t.run('m', codexArgs, { toolUseId: 'toolu_wide' })
    expect(policy(t.codexServers[1])).toBe('on-request read-only') // 모르는 모드는 가장 좁게
  })

  it.each([
    ['auto가 없는 계정', { agyModes: ['default', 'accept-edits', 'plan'] }, undefined, 'default'],
    ['auto가 있는 계정', { agyModes: ['default', 'accept-edits', 'auto', 'plan'] }, undefined, 'auto'],
    ['모드 변경 실패', { setModeFails: true }, 'accept-edits', 'default']
  ])('agy(%s): 적용된 모드로 계산한다', async (_name, options, saved, expected) => {
    const t = await setup(options)
    if (saved) {
      t.mgr.update('g', { permission: saved })
      for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0))
    }
    await t.run('g', { ai: 'claude', model: 'opus', prompt: 'x' })
    expect(claudeMode()).toBe(expected)
  })

  it('Codex: 턴 중에 설정을 넓혀도 그 턴의 모드까지만 주고, 좁히면 바로 좁아진다', async () => {
    const t = await setup({ codexAnswer: false })
    t.store.agentsOf(t.project).push({ id: 'c', name: '코덱', provider: 'codex', permissionSetting: 'default', items: [] })
    t.mgr.send('c', '일해')
    await vi.waitFor(() => expect(t.codexServers[0]?.requests('turn/start')).toHaveLength(1))
    t.mgr.update('c', { permission: 'auto' })
    await t.run('c', { ...codexArgs, background: true })
    expect(policy(t.codexServers[1])).toBe('untrusted workspace-write')
    t.mgr.update('c', { permission: 'readOnly' })
    await t.run('c', { ...codexArgs, background: true })
    expect(policy(t.codexServers[2])).toBe('on-request read-only')
  })

  it('도구로 부른 서브가 다시 부르면 그 서브의 실제 모드로 계산한다', async () => {
    const t = await setup({ agyAnswer: false, agyModes: ['default', 'accept-edits', 'plan'] })
    const child = t.sessionOf((await t.run('m', { ai: 'antigravity', model: 'Helium', prompt: 'x', background: true })).text)
    expect(t.mgr['delegator']['runs'].get(child)!.record.permissionSetting).toBe('auto') // Claude auto -> agy auto를 요청했지만
    await t.run(child, codexArgs) // 그 계정에 auto가 없어 수동으로 돈다
    expect(policy(t.codexServers[0])).toBe('untrusted workspace-write')
  })
})

describe('검수 1회차', () => {
  const policy = (server: Codex): unknown => server.requests('thread/start')[0].params.approvalPolicy + ' ' + server.requests('thread/start')[0].params.sandbox
  const record = (t: Awaited<ReturnType<typeof setup>>, id: string) => t.mgr['delegator']['runs'].get(id)!.record

  it('PreToolUse의 permission_mode가 AgentManager를 지나 피호출 권한에 반영된다', async () => {
    const t = await setup()
    const hook = claude.options[0].hooks.PreToolUse[0].hooks[0]
    await hook({ hook_event_name: 'PreToolUse', tool_name: 'mcp__agentspace__run_subagent', tool_input: {}, tool_use_id: 'toolu_1', permission_mode: 'plan' }, 'toolu_1', {})
    await t.run('m', codexArgs, { toolUseId: 'toolu_1' })
    expect(policy(t.codexServers[0])).toBe('on-request read-only')
  })

  it('/clear는 이어 쓰던 세션과 서브를 잊고, 진행 중이던 실행의 정리가 뒤에 끝나도 남는 것이 없다', async () => {
    const t = await setup({ codexAnswer: false })
    const pending = t.run('m', codexArgs)
    await vi.waitFor(() => expect(t.subs()).toHaveLength(1))
    const id = t.subs()[0].id
    t.mgr.send('m', '/clear')
    expect((await pending).text).toContain('상태: 중단')
    await flush()
    expect(t.subs()).toEqual([])
    expect(t.mgr.items(id)).toEqual([])
    expect(t.mgr.items('m').filter((i) => i.kind === 'peer')).toEqual([])
    expect((await t.run('m', { ai: 'codex', prompt: '다시', session: id })).text).toContain('찾을 수 없습니다')
  })

  it('프로젝트를 멈추면 세션과 서브를 잊는다', async () => {
    const t = await setup()
    const id = t.sessionOf((await t.run('m', codexArgs)).text)
    t.mgr.stopProject(t.project)
    expect(t.subs()).toEqual([])
    expect(t.mgr['delegator']['runs'].has(id)).toBe(false)
  })

  it('Claude 서브의 항상 허용은 그 세션에만: 규칙은 session 범위로, 모드 바꾸기 제안은 뺀다', async () => {
    const t = await setup()
    claude.answer = 'x'
    const pending = t.run('m', { ai: 'claude', model: 'opus', prompt: 'x' })
    const options = await vi.waitFor(() => {
      expect(claude.options.length).toBeGreaterThan(1)
      return claude.options.at(-1)
    })
    const rules = [{ toolName: 'Bash', ruleContent: 'npm test' }]
    const suggestions = [{ type: 'addRules', rules, behavior: 'allow', destination: 'localSettings' }, { type: 'setMode', mode: 'acceptEdits', destination: 'session' }]
    const answer = options.canUseTool('Bash', { command: 'npm test' }, { signal: new AbortController().signal, suggestions })
    const [req] = t.mgr.metas(t.project)[0].approvals!
    expect(req.canAlways).toBe(true)
    t.mgr.answerApproval('m', req.id, 'always')
    expect((await answer).updatedPermissions).toEqual([{ type: 'addRules', rules, behavior: 'allow', destination: 'session' }])
    // 남는 규칙이 없으면 항상 허용을 숨긴다
    void options.canUseTool('Edit', { file_path: 'a' }, { signal: new AbortController().signal, suggestions: [suggestions[1]] })
    expect(t.mgr.metas(t.project)[0].approvals![0].canAlways).toBe(false)
    await pending
  })

  it('agy 서브의 승인에는 항상 허용이 없다', async () => {
    const t = await setup({ agyAnswer: false })
    await t.run('m', { ai: 'antigravity', model: 'Helium', prompt: 'x', background: true })
    const server = t.agyServers.at(-1)!
    const answer = server.ask('session/request_permission', { sessionId: server.sessionId, toolCall: { toolCallId: 't', name: 'run_command', rawInput: { CommandLine: 'x' } }, options: [{ optionId: 'a', kind: 'allow_once' }, { optionId: 'aa', kind: 'allow_always' }, { optionId: 'r', kind: 'reject_once' }] })
    await vi.waitFor(() => expect(t.mgr.metas(t.project)[0].approvals).toHaveLength(1))
    const [req] = t.mgr.metas(t.project)[0].approvals!
    expect(req.canAlways).toBe(false)
    t.mgr.answerApproval('m', req.id, 'always')
    expect((await answer).result.outcome).toEqual({ outcome: 'selected', optionId: 'a' })
  })

  it('Codex 서브가 도는 중 호출자 권한이 좁아지면 사유를 남기고 중단한다. 넓어지면 그대로 둔다', async () => {
    const t = await setup({ codexAnswer: false })
    t.mgr.update('m', { permission: 'default' })
    await flush()
    const pending = t.run('m', codexArgs)
    await vi.waitFor(() => expect(t.codexServers[0]?.requests('turn/start')).toHaveLength(1))
    t.mgr.update('m', { permission: 'auto' })
    await flush()
    expect(t.subs()[0].status).toBe('running')
    t.mgr.update('m', { permission: 'plan' })
    const r = await pending
    expect([r.ok, r.text]).toEqual([false, expect.stringContaining('호출자의 권한 모드가 낮아져 중단했습니다')])
    expect(t.codexServers[0].closed).toBe(true)
  })

  it('Claude 서브는 진행 중에 모드를 좁히고, 바꾸지 못하면 중단한다', async () => {
    const t = await setup()
    const modes: string[] = []
    claude.setMode = async (mode) => void modes.push(mode)
    // 답하지 않는 Codex 대신, Claude 서브를 init 전 상태로 붙잡을 수 없으므로 delegator의 좁히기를 직접 확인한다
    const adapter = t.mgr['claude']
    const s = t.mgr['runner'].sessions.get('m')!
    expect(await adapter.narrowPermission({ project: t.project, agent: t.store.data.agents[t.project][0] }, s, 'plan')).toBe(true)
    expect([modes, adapter.appliedPermission(s)]).toEqual([['plan'], 'plan'])
    claude.setMode = async () => { throw new Error('x') }
    expect(await adapter.narrowPermission({ project: t.project, agent: t.store.data.agents[t.project][0] }, s, 'default')).toBe(false)
    expect(adapter.appliedPermission(s)).toBe('plan')
  })

  it('Claude 호출자의 모델을 바꿔 수동으로 내려가면 도는 서브에도 전해진다', async () => {
    const t = await setup({ codexAnswer: false })
    const id = t.sessionOf((await t.run('m', { ...codexArgs, background: true })).text)
    expect(record(t, id).permissionSetting).toBe('auto')
    claude.supported = async () => [{ value: 'haiku', supportsAutoMode: false }]
    t.mgr.update('m', { model: 'haiku' })
    await vi.waitFor(() => expect(t.subs()[0].status).toBe('stopped'))
    expect(record(t, id).permissionSetting).toBe('default')
  })

  it('권한 모드 바꾸기에 실패하면 적용 모드를 넓히지 않고, 목록에 없는 모델은 auto로 보지 않는다', async () => {
    const t = await setup()
    const adapter = t.mgr['claude']
    const applied = () => adapter.appliedPermission(t.mgr['runner'].sessions.get('m')!)
    t.mgr.update('m', { permission: 'plan' })
    await flush()
    claude.setMode = async () => { throw new Error('x') }
    t.mgr.update('m', { permission: 'acceptEdits' })
    await flush()
    expect(applied()).toBe('plan')
    claude.setMode = async () => undefined
    claude.supported = async () => []
    t.mgr.update('m', { permission: 'auto' })
    await flush()
    expect(applied()).toBeUndefined()
  })

  it('agy 호출자가 current_mode_update로 낮아지면 도는 서브에 전해진다', async () => {
    const t = await setup({ codexAnswer: false, agyModes: ['default', 'accept-edits', 'auto', 'plan'] })
    await t.run('g', { ...codexArgs, background: true })
    t.agyServers[0].update({ sessionUpdate: 'current_mode_update', currentModeId: 'plan' })
    await vi.waitFor(() => expect(t.mgr.metas(t.project)[1].subagents[0].status).toBe('stopped'))
  })

  it('앱 종료는 시작 중인 실행도 막는다', async () => {
    const t = await setup()
    fs.writeFileSync(path.join(t.project, 'role.md'), '역할')
    const pending = t.run('m', { ...codexArgs, role_file: 'role.md' })
    t.mgr.shutdown()
    expect((await pending).ok).toBe(false)
    expect(t.codexServers).toHaveLength(0)
  })

  it('역할 파일을 읽는 동안 로그아웃되면 열지 않는다', async () => {
    const t = await setup()
    fs.writeFileSync(path.join(t.project, 'role.md'), '역할')
    const pending = t.run('m', { ...codexArgs, role_file: 'role.md' })
    t.store.data.codexAccounts![0].loggedIn = false
    expect((await pending).text).toContain('로그인')
    expect(t.codexServers).toHaveLength(0)
  })

  it('init의 모델을 알 수 없으면 실행하지 않는다', async () => {
    const t = await setup()
    claude.model = ''
    expect((await t.run('m', { ai: 'claude', model: 'opus', prompt: 'x' })).text).toContain('적용되지 않았습니다')
    expect(t.subs()).toEqual([])
  })

  it('background 실행 아래 내장 서브의 파일 표시는 호출자 턴이 끝나도 남기고, 실행 기록은 저장하지 않는다', async () => {
    const t = await setup({ codexAnswer: false })
    const save = vi.spyOn(t.store, 'save')
    const id = t.sessionOf((await t.run('m', { ...codexArgs, background: true })).text)
    t.mgr['subs'].onSubagent(id, { kind: 'subagent', phase: 'started', id: 'child', type: 'Explore', description: 'd', toolUseId: 'toolu_child' }, 'reviewer')
    expect([...t.mgr['subs'].liveRuns()]).toEqual([id, 'child'])
    save.mockClear()
    t.codexServers[0].notify('thread/tokenUsage/updated', { threadId: 'thread-1', tokenUsage: { last: { totalTokens: 10 }, modelContextWindow: 100 } })
    await flush()
    expect(save).not.toHaveBeenCalled()
  })
})

describe('도구로 부른 agy 서브의 파일 쓰기 승인', () => {
  const GUARD = ['acp', '--cli_dir_name', 'agentspace-run']
  const request = (server: Acp, name: string, file: string) =>
    server.ask('session/request_permission', {
      sessionId: server.sessionId,
      toolCall: { toolCallId: 't', name, kind: 'edit', rawInput: { Path: file }, locations: [{ path: file }] },
      options: [{ optionId: 'a', kind: 'allow_once' }, { optionId: 'r', kind: 'reject_once' }]
    })
  const base = (t: Awaited<ReturnType<typeof setup>>) => path.join(t.store.data.antigravityAccounts![0].configDir, '.gemini', 'antigravity-cli')
  const open = async (mode: string | undefined) => {
    const t = await setup({ agyAnswer: false })
    if (mode) t.mgr.update('m', { permission: mode })
    await flush()
    await t.run('m', { ai: 'antigravity', model: 'Helium', prompt: 'x', background: true })
    return { t, server: t.agyServers.at(-1)! }
  }

  it('auto가 아니면 앱 전용 설정 폴더로 열고, 계정 설정을 복사해 묻는 규칙만 더한다. 메인 에이전트와 auto는 그대로다', async () => {
    const t = await setup({ agyAnswer: false })
    fs.mkdirSync(base(t), { recursive: true })
    const user = { model: 'Helium', toolPermission: 'always-proceed', permissions: { allow: ['command(*)'], deny: ['write_file(/x)'], ask: ['read_url(*)'] } }
    const original = `\uFEFF${JSON.stringify(user)}`
    fs.writeFileSync(path.join(base(t), 'settings.json'), original)
    t.mgr.update('m', { permission: 'default' })
    await flush()
    await t.run('m', { ai: 'antigravity', model: 'Helium', prompt: 'x', background: true })
    await t.run('m', { ai: 'antigravity', model: 'Helium', prompt: 'y', background: true })
    expect(t.agyServers.slice(1).map((s) => s.args)).toEqual([GUARD, GUARD])
    expect(t.agyServers[0].args).toEqual(['acp'])
    expect(JSON.parse(fs.readFileSync(path.join(base(t), 'agentspace-run', 'settings.json'), 'utf-8'))).toEqual({
      model: 'Helium',
      permissions: { allow: ['command(*)'], deny: ['write_file(/x)'], ask: ['read_url(*)', 'write_file(*)', 'command(*)', 'mcp(*)'] }
    })
    expect(fs.readFileSync(path.join(base(t), 'settings.json'), 'utf-8')).toBe(original)
    expect(fs.readdirSync(path.join(base(t), 'agentspace-run'))).toEqual(['settings.json'])
    const auto = await open(undefined)
    expect(auto.server.args).toEqual(['acp'])
  })

  it('계정 설정을 읽을 수 없으면 열지 않는다', async () => {
    const t = await setup()
    fs.mkdirSync(base(t), { recursive: true })
    fs.writeFileSync(path.join(base(t), 'settings.json'), '{ broken')
    t.mgr.update('m', { permission: 'default' })
    await flush()
    expect((await t.run('m', { ai: 'antigravity', model: 'Helium', prompt: 'x' })).text).toContain('settings.json')
    expect(t.subs()).toEqual([])
  })

  it('편집 자동 수락은 작업 폴더 안의 쓰기만 허용하고, 밖(정션 포함)은 묻는다', async () => {
    const { t, server } = await open('acceptEdits')
    const outside = path.join(t.dir, 'outside')
    fs.mkdirSync(outside)
    fs.symlinkSync(outside, path.join(t.project, 'link'), 'junction')
    fs.symlinkSync(path.join(t.dir, 'gone'), path.join(t.project, 'broken'), 'junction')
    for (const file of [path.join(t.project, 'a.txt'), path.join(t.project, 'new', 'b.txt')]) {
      for (const name of ['write_file', 'edit_file']) expect((await request(server, name, file)).result.outcome.optionId).toBe('a')
    }
    expect(t.mgr.metas(t.project)[0].approvals).toHaveLength(0)
    for (const file of [path.join(outside, 'c.txt'), path.join(t.project, '..', 'd.txt'), path.join(t.project, 'link', 'e.txt'), path.join(t.project, 'broken', 'f.txt')]) {
      const answer = request(server, 'write_file', file)
      await vi.waitFor(() => expect(t.mgr.metas(t.project)[0].approvals).toHaveLength(1))
      t.mgr.answerApproval('m', t.mgr.metas(t.project)[0].approvals![0].id, 'deny')
      expect((await answer).result.outcome.optionId).toBe('r')
    }
  })

  it.each(['default', 'plan'])('%s: 작업 폴더 안의 쓰기도 묻는다', async (mode) => {
    const { t, server } = await open(mode)
    const answer = request(server, 'write_file', path.join(t.project, 'a.txt'))
    await vi.waitFor(() => expect(t.mgr.metas(t.project)[0].approvals).toHaveLength(1))
    t.mgr.answerApproval('m', t.mgr.metas(t.project)[0].approvals![0].id, 'allow')
    expect((await answer).result.outcome.optionId).toBe('a')
  })

  it('auto로 연 실행은 좁아지면 중단한다(묻는 규칙 없이 열렸다)', async () => {
    const { t } = await open(undefined)
    t.mgr.update('m', { permission: 'default' })
    await vi.waitFor(() => expect(t.subs()[0].status).toBe('stopped'))
  })
})
