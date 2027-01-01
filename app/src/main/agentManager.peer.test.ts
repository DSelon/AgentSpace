import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { PROVIDERS, PROVIDER_LABEL } from '../shared/providers'
import { DEFAULT_SETTINGS, type Provider } from '../shared/types'
import type { InputStream } from '../core/inputStream'

/** 가짜 Claude 세션: 받은 입력을 쌓고, finish()로 턴의 result를 낸다 */
interface FakeClaude { inputs: string[]; finish(): void }
const claudeSessions: FakeClaude[] = []
vi.mock('@anthropic-ai/claude-agent-sdk', async (orig) => ({
  ...(await orig<typeof import('@anthropic-ai/claude-agent-sdk')>()),
  query: ({ prompt }: { prompt: InputStream<{ message: { content: unknown } }> }) => {
    const out: unknown[] = []
    let wake = (): void => undefined
    const s: FakeClaude = { inputs: [], finish: () => { out.push({ type: 'result', subtype: 'success', is_error: false, result: '', session_id: 's' }); wake() } }
    claudeSessions.push(s)
    void (async () => {
      for await (const m of prompt) s.inputs.push(JSON.stringify(m.message.content))
    })()
    const gen = (async function* () {
      for (;;) {
        while (out.length === 0) await new Promise<void>((r) => (wake = r))
        yield out.shift()
      }
    })()
    return Object.assign(gen, { close: () => undefined, interrupt: async () => undefined, getContextUsage: async () => ({}), supportedModels: async () => [] })
  }
}))

const { AgentManager } = await import('./agentManager')
const { ClaudeAccountService } = await import('./claude/accountService')
const { AntigravityAccountService } = await import('./antigravity/accountService')
const { CodexAccountService } = await import('./codex/accountService')
const { CodexRpc } = await import('./codex/rpc')
const { Store } = await import('./store')
const { FakeAcpServer } = await import('./testing/fakeAcp')
const { FakeCodexServer } = await import('./testing/fakeCodex')

function setup() {
  claudeSessions.length = 0
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'am-peer-'))
  const project = path.join(dir, 'proj')
  fs.mkdirSync(project)
  const store = new Store(path.join(dir, 'state.json'))
  store.data.projects = [project]
  store.data.settings = { ...DEFAULT_SETTINGS }
  const codexServers: InstanceType<typeof FakeCodexServer>[] = []
  const connect = (env: NodeJS.ProcessEnv) => {
    const s = new FakeCodexServer(env)
    s.handlers['thread/start'] = () => ({ thread: { id: `thread-${codexServers.length}` }, model: 'gpt-fake' })
    codexServers.push(s)
    return new CodexRpc(s)
  }
  const agyServers: InstanceType<typeof FakeAcpServer>[] = []
  const claude = new ClaudeAccountService(store, path.join(dir, 'claude'))
  const codex = new CodexAccountService(store, path.join(dir, 'codex'), { openUrl: () => undefined, connect })
  const agy = new AntigravityAccountService(store, path.join(dir, 'agy'), { run: async () => ({ code: 0, stdout: '', stderr: '' }), resolve: () => 'agy', realHome: path.join(dir, 'home'), transport: (args, env) => { const s = new FakeAcpServer(args, env); agyServers.push(s); return s } })
  store.data.accounts = [{ id: 'c1', name: '계정', configDir: path.join(dir, 'c1'), loggedIn: true }]
  store.data.activeAccountId = 'c1'
  store.data.codexAccounts = [{ id: 'x1', name: '계정', configDir: path.join(dir, 'codex', 'x1'), loggedIn: true }]
  store.data.activeCodexAccountId = 'x1'
  store.data.antigravityAccounts = [{ id: 'g1', name: '계정', configDir: path.join(dir, 'agy', 'g1'), loggedIn: true }]
  store.data.activeAntigravityAccountId = 'g1'
  const hub = { urlFor: vi.fn(async () => 'http://127.0.0.1:1/mcp/t'), forget: vi.fn(), close: vi.fn() }
  const files = { onToolStart: vi.fn(), onToolEnd: vi.fn(), clearAgent: vi.fn() }
  const mgr = new AgentManager(store, claude, files as never, { snapshot: vi.fn(), push: vi.fn() }, codex, connect, hub, agy)

  /** 받는 에이전트를 만들고, 그 세션에 들어간 입력과 턴을 끝내는 방법을 돌려준다. hold: 턴을 끝내지 않고 둔다 */
  const receiver = async (provider: Provider, name: string) => {
    const before = { claude: claudeSessions.length, codex: codexServers.length, antigravity: agyServers.length }[provider]
    const id = mgr.create(project, name, provider)
    if (provider === 'claude') {
      await vi.waitFor(() => expect(claudeSessions.length).toBeGreaterThan(before))
      const s = claudeSessions[before]
      return { id, inputs: () => s.inputs, finish: () => s.finish() }
    }
    if (provider === 'codex') {
      await vi.waitFor(() => expect(codexServers.length).toBeGreaterThan(before))
      const s = codexServers[before]
      await vi.waitFor(() => expect(s.requests('thread/start')).toHaveLength(1))
      return { id, inputs: () => s.requests('turn/start').map((r) => JSON.stringify(r.params.input)), finish: () => s.notify('turn/completed', { threadId: `thread-${before + 1}`, turn: { id: 'turn-1', status: 'completed', error: null } }) }
    }
    await vi.waitFor(() => expect(agyServers.length).toBeGreaterThan(before))
    const s = agyServers[before]
    s.hold.add('session/prompt')
    await vi.waitFor(() => expect(s.requests('session/new')).toHaveLength(1))
    return { id, inputs: () => s.requests('session/prompt').map((r) => JSON.stringify(r.params.prompt)), finish: () => s.release('session/prompt', { stopReason: 'end_turn' }) }
  }
  return { mgr, project, store, receiver }
}

const PAIRS = PROVIDERS.flatMap((from) => PROVIDERS.filter((to) => to !== from).map((to) => [from, to] as const))

describe('세 AI 사이의 메시지 6방향', () => {
  it('방향은 6개다', () => expect(PAIRS).toHaveLength(6))

  it.each(PAIRS)('%s → %s: 받는 세션에 입력이 가고 peer 말풍선(보낸 이·보낸 AI)이 남는다', async (from, to) => {
    const { mgr, receiver } = setup()
    const a = await receiver(from, '보낸이')
    const b = await receiver(to, '받는이')
    expect(mgr.relay(a.id, '받는이', '전달 확인').ok).toBe(true)
    await vi.waitFor(() => expect(b.inputs()).toHaveLength(1))
    expect(b.inputs()[0]).toContain(`[${PROVIDER_LABEL[from]} 에이전트 '보낸이'가 보낸 메시지]`)
    expect(b.inputs()[0]).toContain('전달 확인')
    expect(mgr.items(b.id).filter((i) => i.kind === 'peer')).toMatchObject([{ text: '전달 확인', from: '보낸이', fromProvider: from }])
    expect(a.inputs()).toHaveLength(0)
    mgr.shutdown()
  })

  it.each(PAIRS)('%s → %s: 받는 쪽이 작업 중이면 대기열에 두었다가 턴이 끝난 뒤 전달한다', async (from, to) => {
    const { mgr, receiver } = setup()
    const a = await receiver(from, '보낸이')
    const b = await receiver(to, '받는이')
    mgr.send(b.id, '먼저 할 일')
    await vi.waitFor(() => expect(b.inputs()).toHaveLength(1))
    expect(mgr.relay(a.id, '받는이', '끼어들기').text).toContain('대기열')
    await new Promise((r) => setTimeout(r, 10))
    expect(b.inputs()).toHaveLength(1)
    b.finish()
    await vi.waitFor(() => expect(b.inputs()).toHaveLength(2))
    expect(b.inputs()[1]).toContain('끼어들기')
    mgr.shutdown()
  })
})

describe('이름이 같은 에이전트', () => {
  it('보낸 쪽이 같은 이름 중 첫째여도 다른 쪽에 전달된다', async () => {
    const { mgr, receiver } = setup()
    const first = await receiver('antigravity', '메인 세션')
    const second = await receiver('codex', '메인 세션')
    expect(mgr.relay(first.id, '메인 세션', '안녕').ok).toBe(true)
    await vi.waitFor(() => expect(second.inputs()).toHaveLength(1))
    expect(first.inputs()).toHaveLength(0)
    mgr.shutdown()
  })

  it('답장은 최근에 그 이름으로 나에게 보낸 에이전트에게 간다', async () => {
    const { mgr, receiver } = setup()
    const first = await receiver('codex', '메인 세션')
    const second = await receiver('antigravity', '메인 세션')
    const other = await receiver('claude', '루나')
    expect(mgr.relay(second.id, '루나', '질문').ok).toBe(true)
    expect(mgr.relay(other.id, '메인 세션', '답').ok).toBe(true)
    await vi.waitFor(() => expect(second.inputs()).toHaveLength(1))
    expect(first.inputs()).toHaveLength(0)
    mgr.shutdown()
  })

  it('같은 이름의 메시지가 함께 대기 중이면, 답장은 지금 처리하는 메시지의 발신자에게 간다', async () => {
    const { mgr, receiver } = setup()
    const b = await receiver('codex', '메인 세션')
    const c = await receiver('antigravity', '메인 세션')
    const d = await receiver('claude', '루나')
    mgr.send(d.id, '작업') // D는 작업 중
    await vi.waitFor(() => expect(d.inputs()).toHaveLength(1))
    expect(mgr.relay(b.id, '루나', 'B의 질문').ok).toBe(true)
    expect(mgr.relay(c.id, '루나', 'C의 질문').ok).toBe(true)

    d.finish() // B의 메시지를 처리하기 시작
    await vi.waitFor(() => expect(d.inputs()).toHaveLength(2))
    expect(mgr.relay(d.id, '메인 세션', 'B에게 답').ok).toBe(true)
    await vi.waitFor(() => expect(b.inputs()).toHaveLength(1))
    expect(c.inputs()).toHaveLength(0)

    d.finish() // C의 메시지를 처리하기 시작
    await vi.waitFor(() => expect(d.inputs()).toHaveLength(3))
    expect(mgr.relay(d.id, '메인 세션', 'C에게 답').ok).toBe(true)
    await vi.waitFor(() => expect(c.inputs()).toHaveLength(1))
    expect(b.inputs()).toHaveLength(1)
    mgr.shutdown()
  })

  it('그 이름이 자기뿐이면 자기 자신 오류', async () => {
    const { mgr, receiver } = setup()
    const a = await receiver('codex', '혼자')
    expect(mgr.relay(a.id, '혼자', 'x')).toEqual({ ok: false, text: '자기 자신에게는 메시지를 보낼 수 없습니다.' })
    mgr.shutdown()
  })
})
