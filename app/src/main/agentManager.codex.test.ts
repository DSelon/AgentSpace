import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS } from '../shared/types'
import { ClaudeAccountService } from './claude/accountService'
import { AgentManager } from './agentManager'
import { CodexAccountService } from './codex/accountService'
import { CodexRpc } from './codex/rpc'
import { Store } from './store'
import { FakeCodexServer } from './testing/fakeCodex'

const nowSec = (): number => Math.floor(Date.now() / 1000)
const limitEvents = (server: FakeCodexServer, resetsInSec: number): void => {
  server.notify('account/rateLimits/updated', { rateLimits: { primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: nowSec() + resetsInSec }, secondary: { usedPercent: 10, windowDurationMins: 10080, resetsAt: nowSec() + 86400 } } })
  server.notify('turn/completed', { threadId: 'thread-1', turn: { id: 'turn-1', status: 'failed', error: { message: '사용량 한도', codexErrorInfo: 'usageLimitExceeded' } } })
}
const flush = async (): Promise<void> => {
  for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0))
}

function setup(settings: Partial<typeof DEFAULT_SETTINGS> = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'am-codex-'))
  const project = path.join(dir, 'proj')
  fs.mkdirSync(project)
  const store = new Store(path.join(dir, 'state.json'))
  store.data.projects = [project]
  store.data.settings = { ...DEFAULT_SETTINGS, ...settings }
  const servers: FakeCodexServer[] = []
  const connect = (env: NodeJS.ProcessEnv): CodexRpc => {
    const s = new FakeCodexServer(env)
    servers.push(s)
    return new CodexRpc(s)
  }
  const codex = new CodexAccountService(store, path.join(dir, 'codex'), { openUrl: () => undefined, connect })
  const claude = new ClaudeAccountService(store, path.join(dir, 'claude'))
  store.data.codexAccounts = [
    { id: 'x1', name: '계정 1', configDir: path.join(dir, 'codex', 'x1'), loggedIn: true },
    { id: 'x2', name: '계정 2', configDir: path.join(dir, 'codex', 'x2'), loggedIn: true }
  ]
  store.data.activeCodexAccountId = 'x1'
  store.data.accounts = [
    { id: 'c1', name: '계정 1', configDir: path.join(dir, 'claude', 'c1'), loggedIn: true },
    { id: 'c2', name: '계정 2', configDir: path.join(dir, 'claude', 'c2'), loggedIn: true }
  ]
  store.data.activeAccountId = 'c1'
  const files = { onToolStart: vi.fn(), onToolEnd: vi.fn(), clearAgent: vi.fn() }
  const notify = { snapshot: vi.fn(), push: vi.fn() }
  const mgr = new AgentManager(store, claude, files as never, notify, codex, connect)
  return { dir, project, store, servers, codex, claude, files, notify, mgr }
}

const started = async (servers: FakeCodexServer[], n = 1): Promise<void> => {
  await vi.waitFor(() => expect(servers.length).toBeGreaterThanOrEqual(n))
  await vi.waitFor(() => expect(servers[n - 1].requests('thread/start').length + servers[n - 1].requests('thread/resume').length).toBeGreaterThan(0))
  await flush()
}

afterEach(() => vi.useRealTimers())

describe('Codex 에이전트 생성·메시지', () => {
  it('생성하면 provider를 저장하고 AgentMeta로 내려주며, 활성 Codex 계정의 CODEX_HOME으로 app-server를 연다', async () => {
    const { mgr, project, store, servers, dir } = setup()
    const id = mgr.create(project, '', 'codex')
    await started(servers)
    expect(store.findAgent(id)?.agent.provider).toBe('codex')
    expect(mgr.metas(project)[0]).toMatchObject({ id, provider: 'codex', permissionSetting: 'auto' })
    expect(servers[0].env['CODEX_HOME']).toBe(path.join(dir, 'codex', 'x1'))
    expect(store.findAgent(id)?.agent.sessionId).toBe('thread-1')
  })

  it('Claude 에이전트는 provider가 claude이고 기본 모델 설정을 유지한다', () => {
    const { mgr, project } = setup()
    // 활성 Claude 계정이 없는 상태로 만들어 실제 claude 프로세스를 띄우지 않는다
    mgr['store'].data.activeAccountId = undefined
    mgr.create(project, '', 'claude')
    expect(mgr.metas(project)[0]).toMatchObject({ provider: 'claude', modelSetting: 'opus', effortSetting: 'medium', permissionSetting: 'auto' })
  })

  it('생성 직후 보낸 메시지도 thread가 열린 뒤 turn/start로 전달된다', async () => {
    const { mgr, project, servers } = setup()
    const id = mgr.create(project, '', 'codex')
    mgr.send(id, '안녕')
    await vi.waitFor(() => expect(servers[0].requests('turn/start')).toHaveLength(1))
    expect(servers[0].requests('turn/start')[0].params.input[0]).toMatchObject({ type: 'text', text: '안녕' })
    expect(mgr.metas(project)[0].status).toBe('running')
  })

  it('응답 이벤트가 대화 항목이 되고, 턴이 끝나면 대기 중이던 연속 입력을 이어 보낸다', async () => {
    const { mgr, project, servers } = setup()
    const id = mgr.create(project, '', 'codex')
    mgr.send(id, '첫째')
    await vi.waitFor(() => expect(servers[0].requests('turn/start')).toHaveLength(1))
    mgr.send(id, '둘째') // 작업 중 연속 입력: 큐에 쌓인다
    await flush()
    expect(servers[0].requests('turn/start')).toHaveLength(1)
    servers[0].notify('item/completed', { threadId: 'thread-1', item: { type: 'agentMessage', id: 'm1', text: '답변' } })
    servers[0].notify('turn/completed', { threadId: 'thread-1', turn: { id: 'turn-1', status: 'completed', error: null } })
    await vi.waitFor(() => expect(servers[0].requests('turn/start')).toHaveLength(2))
    expect(servers[0].requests('turn/start')[1].params.input[0].text).toBe('둘째')
    expect(mgr.items(id).map((i) => [i.kind, i.text])).toEqual([['user', '첫째'], ['user', '둘째'], ['assistant', '답변']])
  })

  it('중단은 turn/interrupt를 보내고 결과가 오면 중단 안내와 함께 유휴로 돌아간다', async () => {
    const { mgr, project, servers } = setup()
    const id = mgr.create(project, '', 'codex')
    mgr.send(id, '긴 작업')
    await vi.waitFor(() => expect(servers[0].requests('turn/start')).toHaveLength(1))
    await flush()
    mgr.stop(id)
    await vi.waitFor(() => expect(servers[0].requests('turn/interrupt')).toHaveLength(1))
    servers[0].notify('turn/completed', { threadId: 'thread-1', turn: { id: 'turn-1', status: 'interrupted', error: null } })
    await vi.waitFor(() => expect(mgr.metas(project)[0].status).toBe('idle'))
    expect(mgr.items(id).at(-1)).toMatchObject({ kind: 'system', text: '작업을 중단했습니다.' })
  })

  it('도구 항목은 파일 추적기에 알리고(파일 변경은 파일별 쓰기), 끝나면 함께 끝낸다', async () => {
    const { mgr, project, servers, files } = setup()
    const id = mgr.create(project, '에이전트', 'codex')
    mgr.send(id, '고쳐')
    await vi.waitFor(() => expect(servers[0].requests('turn/start')).toHaveLength(1))
    await flush()
    servers[0].notify('item/started', { threadId: 'thread-1', item: { type: 'fileChange', id: 'f1', changes: [{ path: 'a.ts', kind: { type: 'add' }, diff: '' }, { path: 'b.ts', kind: { type: 'update', move_path: null }, diff: '' }] } })
    await vi.waitFor(() => expect(files.onToolStart).toHaveBeenCalledTimes(3))
    const tools = files.onToolStart.mock.calls.map((c) => [c[2], c[3], c[4]])
    expect(tools).toEqual([
      ['apply_patch', { changes: [{ path: 'a.ts', kind: 'add' }, { path: 'b.ts', kind: 'update' }] }, 'f1'],
      ['Write', { file_path: 'a.ts' }, 'f1#0'],
      ['Edit', { file_path: 'b.ts' }, 'f1#1']
    ])
    servers[0].notify('item/completed', { threadId: 'thread-1', item: { type: 'fileChange', id: 'f1', status: 'completed', changes: [] } })
    await vi.waitFor(() => expect(files.onToolEnd).toHaveBeenCalledTimes(3))
    expect(files.onToolEnd.mock.calls.map((c) => [c[0], c[1]])).toEqual([['f1', true], ['f1#0', true], ['f1#1', true]])
  })

  it('승인 요청은 대화 창의 승인 카드(항상 허용 가능)로 올라오고 응답이 Codex로 돌아간다', async () => {
    const { mgr, project, servers } = setup()
    const id = mgr.create(project, '', 'codex')
    mgr.send(id, 'x')
    await vi.waitFor(() => expect(servers[0].requests('turn/start')).toHaveLength(1))
    await flush()
    const reply = servers[0].ask('item/commandExecution/requestApproval', { threadId: 'thread-1', itemId: 'c1', command: 'npm test' })
    await vi.waitFor(() => expect(mgr.metas(project)[0].approvals).toHaveLength(1))
    const meta = mgr.metas(project)[0]
    expect(meta.approvals?.[0]).toMatchObject({ tool: 'Bash', canAlways: true })
    expect(meta.approvals?.[0].detail).toContain('npm test')
    expect(meta.awaiting).toBe(true)
    mgr.answerApproval(id, meta.approvals![0].id, 'always')
    expect((await reply).result).toEqual({ decision: 'acceptForSession' })
    expect(mgr.metas(project)[0].approvals).toEqual([])
  })

  it('질문 요청은 질문 카드로 올라오고 답이 질문 id별로 돌아간다', async () => {
    const { mgr, project, servers } = setup()
    const id = mgr.create(project, '', 'codex')
    mgr.send(id, 'x')
    await vi.waitFor(() => expect(servers[0].requests('turn/start')).toHaveLength(1))
    await flush()
    const reply = servers[0].ask('item/tool/requestUserInput', { threadId: 'thread-1', itemId: 'q', isBlocking: true, questions: [{ id: 'k1', header: 'h', question: '무엇?', isOther: true, isSecret: false, options: [{ label: '가', description: '' }, { label: '나', description: '' }] }] })
    await vi.waitFor(() => expect(mgr.metas(project)[0].questions).toHaveLength(1))
    const q = mgr.metas(project)[0].questions![0]
    mgr.answerQuestion(id, q.id, [['나']])
    expect((await reply).result).toEqual({ answers: { k1: { answers: ['나'] } } })
    expect(mgr.items(id).filter((i) => i.kind === 'user').map((i) => i.text)).toEqual(['x', '나']) // 고른 답이 사용자 말풍선으로 남는다
  })

  it('컨텍스트 사용량을 이벤트로 받아 저장한다', async () => {
    const { mgr, project, servers } = setup()
    const id = mgr.create(project, '', 'codex')
    mgr.send(id, 'x')
    await vi.waitFor(() => expect(servers[0].requests('turn/start')).toHaveLength(1))
    await flush()
    servers[0].notify('thread/tokenUsage/updated', { threadId: 'thread-1', turnId: 't', tokenUsage: { total: { totalTokens: 1 }, last: { totalTokens: 25800 }, modelContextWindow: 258000 } })
    await vi.waitFor(() => expect(mgr.metas(project)[0].contextPercent).toBe(10))
    expect(mgr.metas(project)[0].contextMax).toBe(258000)
  })

  it('서브에이전트(다른 thread)는 SubagentMeta로 매핑되고 대화가 귀속된다', async () => {
    const { mgr, project, servers } = setup()
    const id = mgr.create(project, '', 'codex')
    mgr.send(id, 'x')
    await vi.waitFor(() => expect(servers[0].requests('turn/start')).toHaveLength(1))
    await flush()
    servers[0].notify('thread/started', { thread: { id: 'sub-a', parentThreadId: 'thread-1', agentNickname: 'Ada', agentRole: 'explorer' } })
    servers[0].notify('item/completed', { threadId: 'sub-a', item: { type: 'agentMessage', id: 'm', text: '서브 답변' } })
    await vi.waitFor(() => expect(mgr.metas(project)[0].subagents).toHaveLength(1))
    expect(mgr.metas(project)[0].subagents[0]).toMatchObject({ id: 'sub-a', type: 'explorer', status: 'running' })
    expect(mgr.items('sub-a').map((i) => i.text)).toEqual(['서브 답변'])
    // 메인 대화에는 섞이지 않는다
    expect(mgr.items(id).some((i) => i.text === '서브 답변')).toBe(false)
  })
})

describe('Codex 서브에이전트 모델·추론 강도', () => {
  it('서브·중첩 서브의 SubagentMeta에 모델·강도가 담기고, 늦게 온 빈 값이 지우지 않는다', async () => {
    const { mgr, project, servers } = setup()
    const id = mgr.create(project, '', 'codex')
    mgr.send(id, 'x')
    await vi.waitFor(() => expect(servers[0].requests('turn/start')).toHaveLength(1))
    await flush()
    const spawn = (receiver: string, model: string, effort: string) => ({ type: 'collabAgentToolCall', id: `c-${receiver}`, tool: 'spawnAgent', status: 'completed', receiverThreadIds: [receiver], prompt: '일', model, reasoningEffort: effort, agentsStates: {} })
    servers[0].notify('item/completed', { threadId: 'thread-1', item: spawn('sub-a', 'gpt-5.5', 'medium') })
    servers[0].notify('item/completed', { threadId: 'sub-a', item: spawn('sub-b', 'gpt-5.6-luna', 'high') })
    servers[0].notify('item/completed', { threadId: 'thread-1', item: { type: 'subAgentActivity', id: 'a', kind: 'completed', agentThreadId: 'sub-a', agentPath: 'p', model: null, reasoningEffort: null } })
    await vi.waitFor(() => expect(mgr.metas(project)[0].subagents).toHaveLength(2))
    expect(mgr.metas(project)[0].subagents).toMatchObject([
      { id: 'sub-a', model: 'gpt-5.5', effort: 'medium', status: 'completed' },
      { id: 'sub-b', model: 'gpt-5.6-luna', effort: 'high', parentId: 'sub-a' }
    ])
  })
})

describe('Codex 서브에이전트 이름', () => {
  it('v1 생성 알림에는 이름이 없어 thread/read의 역할·별명을 채우고, 중첩 서브의 지시는 상위 서브 이름으로 보인다', async () => {
    const { mgr, project, servers } = setup()
    const id = mgr.create(project, '상위', 'codex')
    mgr.send(id, 'x')
    await vi.waitFor(() => expect(servers[0].requests('turn/start')).toHaveLength(1))
    await flush()
    const names: Record<string, { agentNickname: string; agentRole: string | null }> = { 'sub-a': { agentNickname: 'Maxwell', agentRole: null }, 'sub-b': { agentNickname: 'Raman', agentRole: 'explorer' } }
    // 실제 codex는 생성 직후에는 기록 파일이 비어 읽기가 실패한다
    const tried = new Set<string>()
    servers[0].handlers['thread/read'] = (p) => {
      const sub = (p as { threadId: string }).threadId
      if (tried.has(sub)) return { thread: names[sub] }
      tried.add(sub)
      throw new Error('rollout is empty')
    }
    const spawn = (receiver: string, prompt: string) => ({ type: 'collabAgentToolCall', id: `c-${receiver}`, tool: 'spawnAgent', status: 'completed', receiverThreadIds: [receiver], prompt, agentsStates: {} })
    servers[0].notify('item/completed', { threadId: 'thread-1', item: spawn('sub-a', 'A') })
    await vi.waitFor(() => expect(mgr.subagentName(id, 'sub-a')).toBe('Maxwell'))
    servers[0].notify('item/completed', { threadId: 'sub-a', item: spawn('sub-b', 'B') })
    await vi.waitFor(() => expect(mgr.metas(project)[0].subagents[1]?.type).toBe('explorer'))
    expect(mgr.metas(project)[0].subagents).toMatchObject([{ id: 'sub-a', description: 'Maxwell' }, { id: 'sub-b', description: 'Raman', parentId: 'sub-a' }])
    expect([mgr.subagentName(id, 'sub-a'), mgr.subagentName(id, 'sub-b')]).toEqual(['Maxwell', 'explorer'])
    expect(mgr.items('sub-b').map((i) => [i.kind, i.text, i.from])).toEqual([['peer', 'B', 'Maxwell']])
  })

  it('끝난 뒤에 도착한 이름은 채우기만 하고 다시 작업 중으로 만들지 않는다', async () => {
    const { mgr, project, servers } = setup()
    const id = mgr.create(project, '', 'codex')
    mgr.send(id, 'x')
    await vi.waitFor(() => expect(servers[0].requests('turn/start')).toHaveLength(1))
    await flush()
    servers[0].handlers['thread/read'] = () => ({ thread: { agentNickname: 'Lagrange', agentRole: 'worker' } })
    const activity = (kind: string) => ({ type: 'subAgentActivity', id: 'a', kind, agentThreadId: 'sub-a', agentPath: '/root/alpha_task' })
    servers[0].notify('item/completed', { threadId: 'thread-1', item: activity('started') })
    servers[0].notify('item/completed', { threadId: 'thread-1', item: activity('completed') })
    await vi.waitFor(() => expect(mgr.metas(project)[0].subagents[0]?.type).toBe('worker'))
    expect(mgr.metas(project)[0].subagents[0]).toMatchObject({ description: 'alpha_task', status: 'completed' })
  })

  it('새 턴이 지운 서브는 이름이 늦게 와도 되살아나지 않고, 진짜로 재개되면 그 이름으로 보인다', async () => {
    const { mgr, project, servers } = setup()
    const id = mgr.create(project, '', 'codex')
    mgr.send(id, 'x')
    await vi.waitFor(() => expect(servers[0].requests('turn/start')).toHaveLength(1))
    await flush()
    let ready = false
    servers[0].handlers['thread/read'] = () => {
      if (!ready) throw new Error('rollout is empty')
      return { thread: { agentNickname: 'Maxwell', agentRole: 'explorer' } }
    }
    const collab = (tool: string, more: object) => ({ type: 'collabAgentToolCall', id: `c-${tool}`, tool, status: 'completed', receiverThreadIds: ['sub-a'], agentsStates: {}, ...more })
    servers[0].notify('item/completed', { threadId: 'thread-1', item: collab('spawnAgent', { prompt: 'A' }) })
    servers[0].notify('item/completed', { threadId: 'thread-1', item: collab('wait', { agentsStates: { 'sub-a': { status: 'completed' } } }) })
    servers[0].notify('turn/completed', { threadId: 'thread-1', turn: { id: 'turn-1', status: 'completed' } })
    await vi.waitFor(() => expect(mgr.metas(project)[0].status).toBe('idle'))
    mgr.send(id, '다음')
    await vi.waitFor(() => expect(servers[0].requests('turn/start')).toHaveLength(2))
    expect(mgr.metas(project)[0].subagents).toEqual([])

    ready = true
    const failed = servers[0].requests('thread/read').length
    await vi.waitFor(() => expect(servers[0].requests('thread/read').length).toBeGreaterThan(failed), { timeout: 3000 })
    await flush()
    expect(mgr.metas(project)[0].subagents).toEqual([])

    servers[0].notify('item/completed', { threadId: 'sub-a', item: { type: 'agentMessage', id: 'm', text: '이어서' } })
    await vi.waitFor(() => expect(mgr.metas(project)[0].subagents).toHaveLength(1))
    expect(mgr.metas(project)[0].subagents[0]).toMatchObject({ id: 'sub-a', description: 'Maxwell', type: 'explorer', status: 'running' })
    mgr.shutdown()
  })
})

describe('Codex 모델·추론 강도·권한 선택', () => {
  it('Codex가 알려 준 모델 목록으로 기본값을 정하고, 목록에 없는 모델·지원하지 않는 강도는 거부한다', () => {
    const { mgr, project } = setup()
    mgr.setCodexModels([
      { id: 'm-a', name: 'A', efforts: ['low', 'high'], defaultEffort: 'low', isDefault: true },
      { id: 'm-b', name: 'B', efforts: ['medium'], defaultEffort: 'medium', isDefault: false }
    ])
    const id = mgr.create(project, '', 'codex')
    expect(mgr.metas(project)[0]).toMatchObject({ modelSetting: 'm-a', effortSetting: 'low' })
    expect(() => mgr.update(id, { model: 'claude-opus' })).toThrow('모델')
    expect(() => mgr.update(id, { effort: 'max' })).toThrow('추론 강도')
    expect(() => mgr.update(id, { permission: 'plan' })).toThrow('권한')
    mgr.update(id, { model: 'm-b', effort: 'medium', permission: 'readOnly' })
    expect(mgr.metas(project)[0]).toMatchObject({ modelSetting: 'm-b', effortSetting: 'medium', permissionSetting: 'readOnly' })
  })
})

describe('Codex 한도 → 전환 → 재개 (공통 설정, 계정은 제공자별)', () => {
  it('자동 전환이 켜져 있으면 다음 Codex 계정으로 바꾸고 새 app-server에서 공통 재개 메시지로 이어간다', async () => {
    const { mgr, project, servers, store, dir } = setup({ resumeMessage: '공통 이어서' })
    const id = mgr.create(project, '', 'codex')
    mgr.send(id, '작업')
    await vi.waitFor(() => expect(servers[0].requests('turn/start')).toHaveLength(1))
    await flush()
    limitEvents(servers[0], 3600)
    await started(servers, 2)
    expect(servers[1].env['CODEX_HOME']).toBe(path.join(dir, 'codex', 'x2'))
    await vi.waitFor(() => expect(servers[1].requests('turn/start')).toHaveLength(1))
    expect(servers[1].requests('turn/start')[0].params.input[0].text).toBe('공통 이어서')
    expect(store.data.activeCodexAccountId).toBe('x2')
    expect(store.data.codexAccounts![0].limitedUntil).toBeGreaterThan(Date.now())
    // Claude 계정은 그대로
    expect(store.data.activeAccountId).toBe('c1')
    expect(store.data.accounts!.every((a) => a.limitedUntil === undefined)).toBe(true)
    expect(store.data.logs[project].map((l) => l.kind)).toEqual(expect.arrayContaining(['limit_reached', 'account_switch']))
  })

  it('공통 자동 전환이 꺼져 있으면 Codex도 전환하지 않고 그 계정의 초기화까지 대기한다', async () => {
    const { mgr, project, servers, store } = setup({ autoSwitch: false })
    const id = mgr.create(project, '', 'codex')
    mgr.send(id, '작업')
    await vi.waitFor(() => expect(servers[0].requests('turn/start')).toHaveLength(1))
    await flush()
    limitEvents(servers[0], 3600)
    await vi.waitFor(() => expect(mgr.metas(project)[0].status).toBe('waiting_limit'))
    expect(servers).toHaveLength(1)
    expect(store.data.activeCodexAccountId).toBe('x1')
  })

  it('공통 자동 재개가 꺼져 있으면 Codex도 대기하지 않고 한도 상태로 멈춘다', async () => {
    const { mgr, project, servers } = setup({ autoSwitch: false, autoResume: false })
    const id = mgr.create(project, '', 'codex')
    mgr.send(id, '작업')
    await vi.waitFor(() => expect(servers[0].requests('turn/start')).toHaveLength(1))
    await flush()
    limitEvents(servers[0], 3600)
    await vi.waitFor(() => expect(mgr.metas(project)[0].status).toBe('limited'))
  })

  it('초기화 시각이 오면 자동 재개: 한도를 푼 뒤 같은 계정에서 재개 메시지를 보낸다', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const { mgr, project, servers } = setup({ autoSwitch: false, resumeMessage: '다시 시작' })
    const id = mgr.create(project, '', 'codex')
    mgr.send(id, '작업')
    await vi.waitFor(() => expect(servers[0].requests('turn/start')).toHaveLength(1), { timeout: 2000, interval: 5 })
    limitEvents(servers[0], 120)
    await vi.waitFor(() => expect(mgr.metas(project)[0].status).toBe('waiting_limit'), { timeout: 2000, interval: 5 })
    await vi.advanceTimersByTimeAsync(130_000)
    await vi.waitFor(() => expect(servers.some((s) => s.requests('turn/start').some((t) => t.params.input[0].text === '다시 시작'))).toBe(true), { timeout: 2000, interval: 5 })
    mgr.shutdown()
  })

  it('한도 이벤트에 초기화 시각이 없으면 계정 한도 조회로 알아낸다', async () => {
    const { mgr, project, servers, store } = setup({ autoSwitch: false })
    const id = mgr.create(project, '', 'codex')
    mgr.send(id, '작업')
    await vi.waitFor(() => expect(servers[0].requests('turn/start')).toHaveLength(1))
    await flush()
    const reset = nowSec() + 7200
    // 이후 만들어지는 조회용 연결이 가득 찬 구간을 보고한다
    const orig = servers.push.bind(servers)
    servers.push = (...s: FakeCodexServer[]) => {
      for (const x of s) x.handlers['account/rateLimits/read'] = () => ({ rateLimits: { primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: reset }, secondary: null } })
      return orig(...s)
    }
    servers[0].notify('turn/completed', { threadId: 'thread-1', turn: { id: 'turn-1', status: 'failed', error: { message: 'limit', codexErrorInfo: 'usageLimitExceeded' } } })
    await vi.waitFor(() => expect(mgr.metas(project)[0].status).toBe('waiting_limit'))
    expect(store.data.codexAccounts![0].limitedUntil).toBe(reset * 1000)
  })
})

describe('계정 전환은 그 제공자의 에이전트만 다시 시작한다', () => {
  it('Codex 계정을 바꾸면 Claude 에이전트는 건드리지 않는다', async () => {
    const { mgr, project, servers, store } = setup()
    const codexId = mgr.create(project, '코덱스', 'codex')
    store.data.activeAccountId = undefined // Claude 프로세스 없이 Claude 에이전트만 둔다
    const claudeId = mgr.create(project, '클로드', 'claude')
    await started(servers)
    store.data.activeCodexAccountId = 'x2'
    mgr.restartAll('codex')
    await started(servers, 2)
    expect(servers[0].closed).toBe(true)
    expect(servers[1].env['CODEX_HOME']).toContain('x2')
    expect(store.findAgent(claudeId)?.agent.items.some((i) => i.text.includes('계정 전환'))).toBe(false)
    expect(store.findAgent(codexId)?.agent.provider).toBe('codex')
  })
})

describe('Codex 이미지 생성 결과', () => {
  const image = (id: string, savedPath: string | null) => ({ type: 'imageGeneration', id, status: savedPath ? 'completed' : 'failed', savedPath, failure: null })

  it('생성 카드로 알려 준 savedPath 한 파일만 읽을 수 있다(작업 폴더 밖이어도)', async () => {
    const { mgr, project, servers, dir, files } = setup()
    const read = vi.fn(async (p: string) => `data:${p}`)
    Object.assign(files, { readImageFile: read })
    const id = mgr.create(project, '', 'codex')
    mgr.send(id, '그려줘')
    await vi.waitFor(() => expect(servers[0].requests('turn/start')).toHaveLength(1))
    const saved = path.join(dir, 'outside', 'ig_1.png')
    servers[0].notify('item/completed', { threadId: 'thread-1', item: image('g1', saved) })
    await flush()
    const items = mgr.items(id)
    expect(items.find((i) => i.tool === 'ImageGeneration' && i.text === 'ig_1.png')?.input).toMatchObject({ savedPath: saved })
    expect(await mgr.readGeneratedImage(saved)).toBe(`data:${saved}`)
    expect(await mgr.readGeneratedImage(path.join(dir, 'outside', 'other.png'))).toBeUndefined()
    expect(await mgr.readGeneratedImage('relative.png')).toBeUndefined()
    expect(read).toHaveBeenCalledTimes(1)
  })

  it('저장된 대화 항목의 savedPath도 앱을 다시 열어도 읽을 수 있다', async () => {
    const { mgr, project, store, files, dir } = setup()
    Object.assign(files, { readImageFile: async (p: string) => `data:${p}` })
    const id = mgr.create(project, '', 'codex')
    const saved = path.join(dir, 'x', 'ig_2.png')
    store.addItem(store.findAgent(id)!.agent, 'tool', 'ig_2.png', { tool: 'ImageGeneration', input: { savedPath: saved } })
    expect(await mgr.readGeneratedImage(saved)).toBe(`data:${saved}`)
  })
})
