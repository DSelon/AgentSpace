import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS } from '../shared/types'
import { ClaudeAccountService } from './claude/accountService'
import { AgentManager, MAX_RELAYS } from './agentManager'
import { CodexAccountService } from './codex/accountService'
import { CodexRpc } from './codex/rpc'
import { Store } from './store'
import { FakeCodexServer } from './testing/fakeCodex'

const flush = async (): Promise<void> => {
  for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0))
}

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'am-relay-'))
  const project = path.join(dir, 'proj')
  fs.mkdirSync(project)
  const store = new Store(path.join(dir, 'state.json'))
  store.data.projects = [project]
  store.data.settings = { ...DEFAULT_SETTINGS }
  const servers: FakeCodexServer[] = []
  const connect = (env: NodeJS.ProcessEnv): CodexRpc => {
    const s = new FakeCodexServer(env)
    // 서버마다 다른 thread id(에이전트가 둘 이상이어도 알림이 섞이지 않게)
    s.handlers['thread/start'] = () => ({ thread: { id: `thread-${servers.length}` }, model: 'gpt-fake' })
    servers.push(s)
    return new CodexRpc(s)
  }
  const codex = new CodexAccountService(store, path.join(dir, 'codex'), { openUrl: () => undefined, connect })
  const claude = new ClaudeAccountService(store, path.join(dir, 'claude'))
  store.data.codexAccounts = [{ id: 'x1', name: '계정 1', configDir: path.join(dir, 'codex', 'x1'), loggedIn: true }]
  store.data.activeCodexAccountId = 'x1'
  // 활성 Claude 계정이 없어 실제 claude 프로세스를 띄우지 않는다
  const hub = { urlFor: vi.fn(async (id: string) => `http://127.0.0.1:1/mcp/${id}`), forget: vi.fn(), close: vi.fn() }
  const files = { onToolStart: vi.fn(), onToolEnd: vi.fn(), clearAgent: vi.fn() }
  const mgr = new AgentManager(store, claude, files as never, { snapshot: vi.fn(), push: vi.fn() }, codex, connect, hub)
  registry.set(mgr, servers)
  return { project, store, servers, mgr, hub }
}

const started = async (servers: FakeCodexServer[], n: number): Promise<void> => {
  await vi.waitFor(() => expect(servers.length).toBeGreaterThanOrEqual(n))
  await vi.waitFor(() => expect(servers[n - 1].requests('thread/start').length).toBeGreaterThan(0))
  await flush()
}
const turns = (s: FakeCodexServer) => s.requests('turn/start')
afterEach(() => vi.useRealTimers())

describe('에이전트 간 메시지(send_to_agent) 중계', () => {
  it('Claude 에이전트가 보낸 메시지가 Codex 에이전트에 사용자 입력처럼 전달되고 peer 말풍선(보낸 이·제공자)이 남는다', async () => {
    const { mgr, project } = setup()
    const sender = mgr.create(project, '리뷰어', 'claude')
    const receiver = mgr.create(project, '작업자', 'codex')
    await started(setupServers(mgr), 1)
    const res = mgr.relay(sender, '작업자', '이 함수 고쳐줘')
    expect(res).toEqual({ ok: true, text: "'작업자'에게 전달했습니다." })
    const peer = mgr.items(receiver).find((i) => i.kind === 'peer')
    expect(peer).toMatchObject({ text: '이 함수 고쳐줘', from: '리뷰어', fromProvider: 'claude' })
    await vi.waitFor(() => expect(turns(servers(mgr)[0])).toHaveLength(1))
    expect(turns(servers(mgr)[0])[0].params.input[0].text).toBe("[Claude Code 에이전트 '리뷰어'가 보낸 메시지]\n이 함수 고쳐줘\n\n(답은 사용자에게 쓰지 말고 send_to_agent(to='리뷰어')로 보내세요. 더 보낼 내용이 없으면 답하지 않습니다.)")
    expect(mgr.items(receiver).filter((i) => i.kind === 'peer')).toHaveLength(1) // 말풍선은 원문 하나(안내문 없음)
  })

  it('list_agents: 같은 프로젝트의 모든 에이전트를 이름·제공자·상태로 보이고 호출자를 표시한다', () => {
    const { mgr, project } = setup()
    const a = mgr.create(project, 'A', 'codex')
    mgr.create(project, 'B', 'claude')
    expect(mgr.listAgents(a)).toEqual({ ok: true, text: '- A (Codex, idle) (나)\n- B (Claude Code, idle)' })
    expect(mgr.listAgents('nope').ok).toBe(false)
  })

  it('Codex 에이전트가 보낸 메시지는 보낸 쪽 제공자(codex)를 기록한다', async () => {
    const { mgr, project } = setup()
    const a = mgr.create(project, 'A', 'codex')
    const b = mgr.create(project, 'B', 'codex')
    await started(servers(mgr), 2)
    expect(mgr.relay(a, 'b', '안녕').ok).toBe(true) // 이름은 대소문자를 구분하지 않는다
    expect(mgr.items(b).find((i) => i.kind === 'peer')).toMatchObject({ from: 'A', fromProvider: 'codex' })
    await vi.waitFor(() => expect(turns(servers(mgr)[1])).toHaveLength(1))
    expect(turns(servers(mgr)[0])).toHaveLength(0) // 보낸 쪽에는 새 턴이 생기지 않는다
  })

  it('없는 이름과 자기 자신, 빈 내용은 오류를 돌려주고 아무것도 보내지 않는다', async () => {
    const { mgr, project } = setup()
    const a = mgr.create(project, 'A', 'codex')
    mgr.create(project, 'B', 'codex')
    await started(servers(mgr), 2)
    expect(mgr.relay(a, '없는애', 'x')).toEqual({ ok: false, text: "'없는애' 에이전트가 없습니다. 보낼 수 있는 에이전트: B" })
    expect(mgr.relay(a, 'A', 'x')).toEqual({ ok: false, text: '자기 자신에게는 메시지를 보낼 수 없습니다.' })
    expect(mgr.relay(a, 'B', '  ').ok).toBe(false)
    expect(mgr.relay('nope', 'B', 'x').ok).toBe(false)
    await flush()
    expect(turns(servers(mgr)[1])).toHaveLength(0)
  })

  it('받는 쪽이 작업 중이면 대기열에 쌓고, 턴이 끝나면 차례로 보낸다', async () => {
    const { mgr, project } = setup()
    const a = mgr.create(project, 'A', 'codex')
    const b = mgr.create(project, 'B', 'codex')
    await started(servers(mgr), 2)
    mgr.send(b, '먼저 할 일')
    await vi.waitFor(() => expect(turns(servers(mgr)[1])).toHaveLength(1))
    const res = mgr.relay(a, 'B', '끼어들기')
    expect(res.ok).toBe(true)
    expect(res.text).toContain('대기열')
    await flush()
    expect(turns(servers(mgr)[1])).toHaveLength(1)
    servers(mgr)[1].notify('turn/completed', { threadId: 'thread-2', turn: { id: 'turn-1', status: 'completed', error: null } })
    await vi.waitFor(() => expect(turns(servers(mgr)[1])).toHaveLength(2))
    expect(turns(servers(mgr)[1])[1].params.input[0].text).toContain('끼어들기')
  })

  it('받는 쪽이 한도 대기 중이면 자동 재개 메시지를 덮지 않고 대기열에 보관한다', async () => {
    const { mgr, project, store } = setup()
    const a = mgr.create(project, 'A', 'codex')
    const b = mgr.create(project, 'B', 'codex')
    await started(servers(mgr), 2)
    store.runtime.set(b, { status: 'waiting_limit' })
    const resume = { text: '사용자가 보냈던 메시지', attachments: [] }
    mgr['runner'].unsent.set(b, resume)
    const res = mgr.relay(a, 'B', '한도 중에 온 메시지')
    expect(res.ok).toBe(true)
    expect(mgr['runner'].unsent.get(b)).toBe(resume)
    expect(mgr['runner'].queue.get(b)?.map((o) => o.text)).toEqual([expect.stringContaining('한도 중에 온 메시지')])
    await flush()
    expect(turns(servers(mgr)[1])).toHaveLength(0)
    expect(mgr.items(b).some((i) => i.kind === 'peer')).toBe(true) // 대화 창에는 바로 보인다
  })

  it(`사용자 입력 없이 ${MAX_RELAYS}회를 넘기면 핑퐁을 멈추고, 사용자가 메시지를 보내면 다시 센다`, async () => {
    const { mgr, project } = setup()
    const a = mgr.create(project, 'A', 'codex')
    const b = mgr.create(project, 'B', 'codex')
    await started(servers(mgr), 2)
    for (let i = 0; i < MAX_RELAYS; i++) expect(mgr.relay(i % 2 ? b : a, i % 2 ? 'A' : 'B', `핑 ${i}`).ok).toBe(true)
    const blocked = mgr.relay(a, 'B', '더')
    expect(blocked.ok).toBe(false)
    expect(blocked.text).toContain('연속')
    mgr.send(a, '사용자 입력')
    expect(mgr.relay(a, 'B', '다시').ok).toBe(true)
  })

  it('앱이 연 도구 주소를 Codex thread 설정(mcp_servers)에 넣고, 에이전트를 지우면 주소를 폐기한다', async () => {
    const { mgr, project, hub } = setup()
    const a = mgr.create(project, 'A', 'codex')
    await started(servers(mgr), 1)
    const cfg = servers(mgr)[0].requests('thread/start')[0].params.config
    expect(cfg.mcp_servers.agentspace.url).toBe(`http://127.0.0.1:1/mcp/${a}`)
    mgr.delete(a)
    expect(hub.forget).toHaveBeenCalledWith(a)
  })
})

describe('Codex 슬래시 명령', () => {
  it('/compact는 thread/compact/start를 보내고 thread/compacted가 오면 유휴로 돌아온다', async () => {
    const { mgr, project } = setup()
    const id = mgr.create(project, 'A', 'codex')
    await started(servers(mgr), 1)
    mgr.send(id, '/compact')
    await vi.waitFor(() => expect(servers(mgr)[0].requests('thread/compact/start')).toHaveLength(1))
    expect(servers(mgr)[0].requests('thread/compact/start')[0].params).toEqual({ threadId: 'thread-1' })
    expect(mgr.metas(project)[0].status).toBe('running')
    expect(turns(servers(mgr)[0])).toHaveLength(0) // 일반 턴으로 보내지 않는다
    servers(mgr)[0].notify('thread/compacted', { threadId: 'thread-1', turnId: 't' })
    await vi.waitFor(() => expect(mgr.metas(project)[0].status).toBe('idle'))
  })

  it('작업 중에는 /compact를 거절하고, 압축 요청이 실패하면 실행 실패 안내와 함께 유휴로 돌아온다', async () => {
    const { mgr, project } = setup()
    const id = mgr.create(project, 'A', 'codex')
    await started(servers(mgr), 1)
    mgr.send(id, '작업')
    await vi.waitFor(() => expect(turns(servers(mgr)[0])).toHaveLength(1))
    expect(() => mgr.send(id, '/compact')).toThrow('작업 중에는')
    servers(mgr)[0].notify('turn/completed', { threadId: 'thread-1', turn: { id: 'turn-1', status: 'completed', error: null } })
    await vi.waitFor(() => expect(mgr.metas(project)[0].status).toBe('idle'))
    servers(mgr)[0].handlers['thread/compact/start'] = () => {
      throw new Error('압축할 내용이 없습니다')
    }
    mgr.send(id, '/compact')
    await vi.waitFor(() => expect(mgr.metas(project)[0].status).toBe('idle'))
    expect(mgr.items(id).at(-1)?.text).toContain('압축할 내용이 없습니다')
  })

  it('/model <id>는 다음 턴의 모델을 바꾸고, 인자가 없으면 사용 가능한 모델을 안내한다', async () => {
    const { mgr, project } = setup()
    mgr.setCodexModels([{ id: 'gpt-a', name: 'GPT A', efforts: ['low'], defaultEffort: 'low', isDefault: true }, { id: 'gpt-b', name: 'GPT B', efforts: ['low'], defaultEffort: 'low', isDefault: false }])
    const id = mgr.create(project, 'A', 'codex')
    await started(servers(mgr), 1)
    mgr.send(id, '/model')
    expect(mgr.items(id).at(-1)?.text).toContain('gpt-a, gpt-b')
    mgr.send(id, '/model gpt-b')
    expect(mgr.metas(project)[0].modelSetting).toBe('gpt-b')
    expect(() => mgr.send(id, '/model nope')).toThrow('지원하지 않는 모델')
    mgr.send(id, '확인')
    await vi.waitFor(() => expect(turns(servers(mgr)[0])).toHaveLength(1))
    expect(turns(servers(mgr)[0])[0].params.model).toBe('gpt-b')
    expect(turns(servers(mgr)[0])).toHaveLength(1) // /model은 모델 요청이 아니다
  })

  it('스킬 이름(/imagegen 요청)은 스킬 아이템으로 보내고, 메뉴에는 명령과 스킬이 함께 나온다', async () => {
    const { mgr, project } = setup()
    const id = mgr.create(project, 'A', 'codex')
    await started(servers(mgr), 1)
    servers(mgr)[0].handlers['skills/list'] = () => ({ data: [{ cwd: project, skills: [{ name: 'imagegen', description: '이미지 생성\n더', path: 'C:\\s\\imagegen\\SKILL.md', enabled: true }, { name: 'off', description: '', path: 'p', enabled: false }], errors: [] }] })
    const list = await mgr.codexCommands(id)
    expect(list.map((c) => c.name)).toEqual(['clear', 'compact', 'model', 'imagegen'])
    mgr.send(id, '/imagegen 고양이')
    await vi.waitFor(() => expect(turns(servers(mgr)[0])).toHaveLength(1))
    expect(turns(servers(mgr)[0])[0].params.input).toEqual([{ type: 'skill', name: 'imagegen', path: 'C:\\s\\imagegen\\SKILL.md' }, { type: 'text', text: '고양이', text_elements: [] }])
  })

  it('모르는 /이름은 그냥 본문으로 보낸다', async () => {
    const { mgr, project } = setup()
    const id = mgr.create(project, 'A', 'codex')
    await started(servers(mgr), 1)
    mgr.send(id, '/unknown 뭔가')
    await vi.waitFor(() => expect(turns(servers(mgr)[0])).toHaveLength(1))
    expect(turns(servers(mgr)[0])[0].params.input[0].text).toBe('/unknown 뭔가')
  })
})

// 테스트가 만든 가짜 서버 목록을 꺼내는 도우미(setup이 돌려주는 servers를 클로저로 들고 있지 않아도 되게 매니저에 붙여 둔다)
const registry = new WeakMap<AgentManager, FakeCodexServer[]>()
function servers(mgr: AgentManager): FakeCodexServer[] {
  return registry.get(mgr) as FakeCodexServer[]
}
function setupServers(mgr: AgentManager): FakeCodexServer[] {
  return servers(mgr)
}
