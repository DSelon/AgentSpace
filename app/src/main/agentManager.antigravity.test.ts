import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS } from '../shared/types'
import { AccountService } from './accountService'
import { AgentManager } from './agentManager'
import { AntigravityAccountService, type AgyRunResult } from './antigravity/accountService'
import { AgySubagents } from './antigravity/subagents'
import { CodexRpc } from './codex/rpc'
import { Store } from './store'
import { FakeAcpServer } from './testing/fakeAcp'

const flush = async (): Promise<void> => {
  for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0))
}
const usageJson = (remaining: number, resetIso: string): string => JSON.stringify({ command: { data: { groups: [{ name: 'Gemini Models', buckets: [{ id: 'gemini-weekly', window: 'weekly', remaining_fraction: remaining, reset_time: resetIso }] }] } } })

function setup(settings: Partial<typeof DEFAULT_SETTINGS> = {}, usage: () => string | Promise<string> = () => usageJson(0.5, '2099-01-01T00:00:00Z')) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'am-agy-'))
  const project = path.join(dir, 'proj')
  fs.mkdirSync(project)
  const store = new Store(path.join(dir, 'state.json'))
  store.data.projects = [project]
  store.data.settings = { ...DEFAULT_SETTINGS, ...settings }
  const servers: FakeAcpServer[] = []
  const runs: string[][] = []
  const run = async (args: string[]): Promise<AgyRunResult> => {
    runs.push(args)
    return args[0] === 'usage' ? { code: 0, stdout: await usage(), stderr: '' } : { code: 0, stdout: '', stderr: '' }
  }
  const agy = new AntigravityAccountService(store, path.join(dir, 'agy'), { run, resolve: () => 'agy', realHome: path.join(dir, 'home'), transport: (args, env) => { const s = new FakeAcpServer(args, env); servers.push(s); return s } })
  const claude = new AccountService(store, path.join(dir, 'claude'))
  store.data.antigravityAccounts = [
    { id: 'g1', name: '계정 1', configDir: path.join(dir, 'agy', 'g1'), loggedIn: true },
    { id: 'g2', name: '계정 2', configDir: path.join(dir, 'agy', 'g2'), loggedIn: true }
  ]
  store.data.activeAntigravityAccountId = 'g1'
  store.data.accounts = [{ id: 'c1', name: '계정 1', configDir: path.join(dir, 'claude', 'c1'), loggedIn: true }]
  store.data.activeAccountId = 'c1'
  const files = { onToolStart: vi.fn(), onToolEnd: vi.fn(), clearAgent: vi.fn() }
  const notify = { snapshot: vi.fn(), push: vi.fn() }
  const hub = { urlFor: vi.fn(async () => 'http://127.0.0.1:1/mcp/tok'), forget: vi.fn(), close: vi.fn() }
  const mgr = new AgentManager(store, claude, files as never, notify, undefined, undefined, hub, agy, (a, cwd) => agy.connect(a, cwd))
  return { dir, project, store, servers, runs, agy, files, notify, mgr, hub }
}

const started = async (servers: FakeAcpServer[], n = 1): Promise<void> => {
  await vi.waitFor(() => expect(servers.length).toBeGreaterThanOrEqual(n))
  await vi.waitFor(() => expect(servers[n - 1].requests('session/new').length + servers[n - 1].requests('session/resume').length).toBeGreaterThan(0))
  await flush()
}
const prompts = (s: FakeAcpServer): string[] => s.requests('session/prompt').map((r) => r.params.prompt[0].text)
const chunk = (text: string) => ({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } })

afterEach(() => vi.useRealTimers())

describe('Antigravity 에이전트 생성·메시지', () => {
  it('생성하면 provider를 저장하고, 활성 계정 폴더를 USERPROFILE로 지정해 agy acp를 연다', async () => {
    const { mgr, project, store, servers, dir } = setup()
    const id = mgr.create(project, '', 'antigravity')
    await started(servers)
    expect(store.findAgent(id)?.agent.provider).toBe('antigravity')
    expect(mgr.metas(project)[0]).toMatchObject({ id, provider: 'antigravity', permissionSetting: 'auto', effortSetting: '' })
    expect(servers[0].args).toEqual(['acp'])
    expect(servers[0].env['USERPROFILE']).toBe(path.join(dir, 'agy', 'g1'))
    expect(servers[0].env['HOME']).toBe(path.join(dir, 'home'))
    expect(store.findAgent(id)?.agent.sessionId).toBe('sess-1')
    expect(servers[0].requests('session/new')[0].params).toEqual({ cwd: project, mcpServers: [{ type: 'http', name: 'agentspace', url: 'http://127.0.0.1:1/mcp/tok', headers: [] }] })
    mgr.shutdown()
  })

  it('권한 모드를 고른 적이 없으면 화면에 보이는 자동을 실제 세션에도 적용하고, 수동으로 바꾸면 agy 기본 모드로 되돌린다', async () => {
    const { mgr, project, servers } = setup()
    const id = mgr.create(project, '', 'antigravity')
    await started(servers)
    expect(servers[0].requests('session/set_mode').map((r) => r.params)).toEqual([{ sessionId: 'sess-1', modeId: 'auto' }])
    mgr.update(id, { permission: 'default' })
    await vi.waitFor(() => expect(servers[0].requests('session/set_mode').at(-1)?.params).toEqual({ sessionId: 'sess-1', modeId: 'default' }))
    mgr.shutdown()
  })

  it('생성 직후 보낸 메시지도 세션이 열린 뒤 session/prompt로 전달된다', async () => {
    const { mgr, project, servers } = setup()
    const id = mgr.create(project, '', 'antigravity')
    mgr.send(id, '안녕')
    await vi.waitFor(() => expect(servers[0].requests('session/prompt')).toHaveLength(1))
    expect(prompts(servers[0])).toEqual(['안녕'])
    await vi.waitFor(() => expect(mgr.metas(project)[0].status).toBe('idle'))
    mgr.shutdown()
  })

  it('응답 이벤트가 대화 항목이 되고, 작업 중 연속 입력은 턴이 끝난 뒤 차례로 보낸다', async () => {
    const { mgr, project, servers } = setup()
    const id = mgr.create(project, '', 'antigravity')
    await started(servers)
    servers[0].hold.add('session/prompt')
    mgr.send(id, '첫째')
    await vi.waitFor(() => expect(servers[0].requests('session/prompt')).toHaveLength(1))
    mgr.send(id, '둘째')
    await flush()
    expect(servers[0].requests('session/prompt')).toHaveLength(1)
    servers[0].update(chunk('답변'))
    servers[0].release('session/prompt', { stopReason: 'end_turn' })
    await vi.waitFor(() => expect(servers[0].requests('session/prompt')).toHaveLength(2))
    expect(prompts(servers[0])).toEqual(['첫째', '둘째'])
    expect(mgr.items(id).map((i) => [i.kind, i.text])).toEqual([['user', '첫째'], ['user', '둘째'], ['assistant', '답변']])
    mgr.shutdown()
  })

  it('중단은 session/cancel을 보내고 취소 결과가 오면 중단 안내와 함께 유휴로 돌아간다', async () => {
    const { mgr, project, servers } = setup()
    const id = mgr.create(project, '', 'antigravity')
    await started(servers)
    servers[0].hold.add('session/prompt')
    mgr.send(id, '긴 작업')
    await vi.waitFor(() => expect(servers[0].requests('session/prompt')).toHaveLength(1))
    mgr.stop(id)
    await vi.waitFor(() => expect(servers[0].notifications('session/cancel')).toHaveLength(1))
    servers[0].release('session/prompt', { stopReason: 'cancelled' })
    await vi.waitFor(() => expect(mgr.metas(project)[0].status).toBe('idle'))
    expect(mgr.items(id).at(-1)).toMatchObject({ kind: 'system', text: '작업을 중단했습니다.' })
    expect(mgr.items(id).some((i) => i.text.startsWith('실행 실패'))).toBe(false)
    mgr.shutdown()
  })

  it('도구 호출은 파일 추적기에 알리고(편집은 쓰기 도구) 끝나면 함께 끝낸다', async () => {
    const { mgr, project, servers, files } = setup()
    const id = mgr.create(project, '에이전트', 'antigravity')
    await started(servers)
    servers[0].hold.add('session/prompt')
    mgr.send(id, '고쳐')
    await vi.waitFor(() => expect(servers[0].requests('session/prompt')).toHaveLength(1))
    servers[0].update({ sessionUpdate: 'tool_call', toolCallId: 'e1', title: 'Edit', kind: 'edit', status: 'in_progress', content: [{ type: 'diff', path: 'a.ts', oldText: 'a', newText: 'b' }] })
    await vi.waitFor(() => expect(files.onToolStart).toHaveBeenCalledTimes(1))
    expect(files.onToolStart.mock.calls[0].slice(2, 5)).toEqual(['Edit', { file_path: 'a.ts', old_string: 'a', new_string: 'b' }, 'e1'])
    servers[0].update({ sessionUpdate: 'tool_call_update', toolCallId: 'e1', status: 'completed' })
    await vi.waitFor(() => expect(files.onToolEnd).toHaveBeenCalledWith('e1', true))
    expect(mgr.items(id).find((i) => i.kind === 'tool')).toMatchObject({ tool: 'Edit', text: 'a.ts' })
    servers[0].release('session/prompt')
    mgr.shutdown()
  })

  it('승인 요청은 대화 창의 승인 카드로 올라오고 응답이 agy로 돌아간다', async () => {
    const { mgr, project, servers } = setup()
    const id = mgr.create(project, '', 'antigravity')
    await started(servers)
    servers[0].hold.add('session/prompt')
    mgr.send(id, 'x')
    await vi.waitFor(() => expect(servers[0].requests('session/prompt')).toHaveLength(1))
    const options = [{ optionId: 'o1', name: 'Allow', kind: 'allow_once' }, { optionId: 'o2', name: 'Always', kind: 'allow_always' }, { optionId: 'o3', name: 'Reject', kind: 'reject_once' }]
    const reply = servers[0].ask('session/request_permission', { sessionId: 'sess-1', toolCall: { toolCallId: 'c1', title: 'npm test', kind: 'execute', rawInput: { command: 'npm test' } }, options })
    await vi.waitFor(() => expect(mgr.metas(project)[0].approvals).toHaveLength(1))
    const meta = mgr.metas(project)[0]
    expect(meta.approvals?.[0]).toMatchObject({ tool: 'Bash', canAlways: true })
    expect(meta.approvals?.[0].detail).toContain('npm test')
    expect(meta.awaiting).toBe(true)
    mgr.answerApproval(id, meta.approvals![0].id, 'allow')
    expect((await reply).result).toEqual({ outcome: { outcome: 'selected', optionId: 'o1' } })
    // 거부
    const reply2 = servers[0].ask('session/request_permission', { sessionId: 'sess-1', toolCall: { toolCallId: 'c2', title: 'rm', kind: 'execute' }, options })
    await vi.waitFor(() => expect(mgr.metas(project)[0].approvals).toHaveLength(1))
    mgr.answerApproval(id, mgr.metas(project)[0].approvals![0].id, 'deny')
    expect((await reply2).result.outcome.optionId).toBe('o3')
    servers[0].release('session/prompt')
    mgr.shutdown()
  })

  it('컨텍스트 사용량을 이벤트로 받아 저장한다', async () => {
    const { mgr, project, servers } = setup()
    const id = mgr.create(project, '', 'antigravity')
    await started(servers)
    servers[0].hold.add('session/prompt')
    mgr.send(id, 'x')
    await vi.waitFor(() => expect(servers[0].requests('session/prompt')).toHaveLength(1))
    servers[0].update({ sessionUpdate: 'usage_update', used: 25000, size: 250000 })
    await vi.waitFor(() => expect(mgr.metas(project)[0].contextPercent).toBe(10))
    expect(mgr.metas(project)[0].contextMax).toBe(250000)
    servers[0].release('session/prompt')
    mgr.shutdown()
  })

  it('턴이 끝나면 사용량을 조회해 계정에 반영한다(60초에 한 번까지)', async () => {
    const { mgr, project, servers, store, runs } = setup()
    const id = mgr.create(project, '', 'antigravity')
    await started(servers)
    mgr.send(id, 'a')
    await vi.waitFor(() => expect(store.data.antigravityAccounts![0].usage?.['gemini-weekly']).toBeDefined())
    expect(store.data.antigravityAccounts![0].usage!['gemini-weekly'].utilizationPercent).toBe(50)
    const count = runs.filter((a) => a[0] === 'usage').length
    await vi.waitFor(() => expect(mgr.metas(project)[0].status).toBe('idle'))
    mgr.send(id, 'b')
    await vi.waitFor(() => expect(servers[0].requests('session/prompt')).toHaveLength(2))
    await vi.waitFor(() => expect(mgr.metas(project)[0].status).toBe('idle'))
    await flush()
    expect(runs.filter((a) => a[0] === 'usage')).toHaveLength(count)
    mgr.shutdown()
  })
})

describe('Antigravity 모델·권한 선택', () => {
  it('성공한 턴은 사용량 조회가 끝나지 않아도 바로 유휴가 된다', async () => {
    const { mgr, project, servers, runs } = setup({}, () => new Promise<string>(() => undefined))
    const id = mgr.create(project, '', 'antigravity')
    mgr.send(id, '안녕')
    await vi.waitFor(() => expect(runs.some((r) => r[0] === 'usage')).toBe(true))
    await started(servers)
    await vi.waitFor(() => expect(mgr.metas(project)[0].status).toBe('idle'))
    mgr.shutdown()
  })

  it('agy가 알려 준 모델 목록으로 기본값을 정하고, 목록에 없는 모델·추론 강도·다른 제공자의 권한 모드는 거부한다', async () => {
    const { mgr, project, servers } = setup()
    mgr.setAntigravityModels([{ id: 'gemini-fake', name: 'F', efforts: [], defaultEffort: '' }, { id: 'gem-b', name: 'B', efforts: [], defaultEffort: '' }])
    const id = mgr.create(project, '', 'antigravity')
    await started(servers)
    expect(mgr.metas(project)[0]).toMatchObject({ modelSetting: 'gemini-fake' }) // 실행에서 확인한 모델이 선택된 값
    expect(() => mgr.update(id, { model: 'claude-opus' })).toThrow('모델')
    expect(() => mgr.update(id, { effort: 'high' })).toThrow('추론 강도')
    expect(() => mgr.update(id, { permission: 'readOnly' })).toThrow('권한')
    mgr.update(id, { model: 'gem-b', permission: 'accept-edits' })
    expect(mgr.metas(project)[0]).toMatchObject({ modelSetting: 'gem-b', permissionSetting: 'accept-edits' })
    await vi.waitFor(() => expect(servers[0].requests('session/set_model').at(-1)?.params).toEqual({ sessionId: 'sess-1', modelId: 'gem-b' }))
    expect(servers[0].requests('session/set_mode').at(-1)?.params).toEqual({ sessionId: 'sess-1', modeId: 'accept-edits' })
    mgr.shutdown()
  })

  it('/model 명령은 앱이 처리하고(agy에는 보내지 않음), 그 밖의 /명령은 agy가 알려 준 목록에 나온다', async () => {
    const { mgr, project, servers } = setup()
    mgr.setAntigravityModels([{ id: 'gem-a', name: 'A', efforts: [], defaultEffort: '' }])
    const id = mgr.create(project, '', 'antigravity')
    await started(servers)
    mgr.send(id, '/model gem-a')
    await vi.waitFor(() => expect(mgr.items(id).at(-1)?.text).toBe('모델을 A(으)로 바꿨습니다. 다음 응답부터 적용됩니다.'))
    expect(servers[0].requests('session/prompt')).toHaveLength(0)
    servers[0].update({ sessionUpdate: 'available_commands_update', availableCommands: [{ name: 'review', description: '검토' }] })
    await flush()
    expect(mgr.agyCommands(id).map((c) => c.name)).toEqual(['clear', 'model', 'review'])
    mgr.send(id, '/review src')
    await vi.waitFor(() => expect(prompts(servers[0])).toEqual(['/review src']))
    mgr.shutdown()
  })
})

describe('Antigravity 모델·추론 강도: 화면에 보이는 값과 agy에 적용한 값이 같다', () => {
  const MODELS = [
    { id: 'gemini-4-neon', name: 'Gemini 4 Neon', efforts: ['low', 'medium', 'high', 'xhigh'], defaultEffort: 'high' },
    { id: 'gemini-3.1-pro', name: 'Gemini 3.1 Pro', efforts: ['low', 'high'], defaultEffort: 'high' }
  ]
  const shown = (mgr: ReturnType<typeof setup>['mgr'], project: string) => {
    const m = mgr.metas(project)[0]
    return [m.modelSetting, m.effortSetting]
  }
  const sent = (s: FakeAcpServer) => s.requests('session/set_model').map((r) => r.params.modelId)

  it('고른 값도 실행한 값도 없으면 목록의 첫 모델과 기본 강도를 보이고 그대로 적용한다', async () => {
    const { mgr, project, servers, store } = setup()
    mgr.setAntigravityModels(MODELS)
    const id = mgr.create(project, '', 'antigravity')
    expect(shown(mgr, project)).toEqual(['gemini-4-neon', 'high'])
    await vi.waitFor(() => expect(servers).toHaveLength(1))
    servers[0].handlers['session/new'] = () => ({ sessionId: 'sess-1', models: { currentModelId: 'gemini-3.1-pro-low', availableModels: [] } })
    await started(servers)
    await vi.waitFor(() => expect(sent(servers[0])).toEqual(['gemini-4-neon-high']))
    expect(shown(mgr, project)).toEqual(['gemini-4-neon', 'high'])
    expect(servers[0].requests('session/set_config_option')).toEqual([])
    expect(store.findAgent(id)?.agent.modelSetting).toBeUndefined()
    mgr.shutdown()
  })

  it('/model 적용에 실패하면 바꿨다고 안내하지 않는다', async () => {
    const { mgr, project, servers } = setup()
    mgr.setAntigravityModels(MODELS)
    const id = mgr.create(project, '', 'antigravity')
    await started(servers)
    servers[0].handlers['session/set_model'] = () => {
      throw new Error('invalid model')
    }
    mgr.send(id, '/model gemini-3.1-pro')
    await vi.waitFor(() => expect(mgr.items(id).at(-1)?.text).toBe('모델을 Gemini 3.1 Pro(으)로 바꾸지 못했습니다.'))
    expect(mgr.items(id).some((i) => i.text.includes('바꿨습니다'))).toBe(false)
    mgr.shutdown()
  })

  it('강도를 바꾸면 적용하고, 지원하지 않는 강도가 되는 모델로 바꾸면 보정한 값을 보이고 적용한다', async () => {
    const { mgr, project, servers, store } = setup()
    mgr.setAntigravityModels(MODELS)
    const id = mgr.create(project, '', 'antigravity')
    await vi.waitFor(() => expect(servers).toHaveLength(1))
    servers[0].handlers['session/new'] = () => ({ sessionId: 'sess-1', models: { currentModelId: 'gemini-4-neon-high', availableModels: [] } })
    await started(servers)
    await vi.waitFor(() => expect(shown(mgr, project)).toEqual(['gemini-4-neon', 'high']))
    mgr.update(id, { effort: 'xhigh' })
    expect(shown(mgr, project)).toEqual(['gemini-4-neon', 'xhigh'])
    await vi.waitFor(() => expect(sent(servers[0]).at(-1)).toBe('gemini-4-neon-xhigh'))
    mgr.update(id, { model: 'gemini-3.1-pro' })
    expect(shown(mgr, project)).toEqual(['gemini-3.1-pro', 'high'])
    await vi.waitFor(() => expect(sent(servers[0]).at(-1)).toBe('gemini-3.1-pro-high'))
    expect(store.findAgent(id)?.agent).toMatchObject({ modelSetting: 'gemini-3.1-pro', effortSetting: 'high' })
    expect(() => mgr.update(id, { effort: 'medium' })).toThrow('추론 강도')
    mgr.shutdown()
  })

  it("저장된 'gemini-4-neon-low' 형식은 계열과 강도로 읽는다", async () => {
    const { mgr, project, store, servers } = setup()
    store.agentsOf(project).push({ id: 'old', name: 'O', provider: 'antigravity', items: [], modelSetting: 'gemini-4-neon-low', model: 'gemini-4-neon-high' })
    mgr.setAntigravityModels(MODELS)
    expect(shown(mgr, project)).toEqual(['gemini-4-neon', 'low'])
    mgr.send('old', '/model gemini-3.1-pro-low')
    mgr.send('old', '작업')
    await vi.waitFor(() => expect(sent(servers[0]).at(-1)).toBe('gemini-3.1-pro-low'))
    expect(shown(mgr, project)).toEqual(['gemini-3.1-pro', 'low'])
    mgr.shutdown()
  })
})

describe('Antigravity 한도 → 전환 → 재개 (공통 설정, 계정은 제공자별)', () => {
  it('한도 오류가 오면 다음 Antigravity 계정으로 바꾸고 새 세션에서 공통 재개 메시지로 이어가며 대화 기록도 옮긴다', async () => {
    const { mgr, project, servers, store, dir } = setup({ resumeMessage: '공통 이어서' })
    const conv = path.join(dir, 'agy', 'g1', '.gemini', 'antigravity-cli', 'conversations')
    fs.mkdirSync(conv, { recursive: true })
    fs.writeFileSync(path.join(conv, 'sess-1.pb'), 'data')
    const id = mgr.create(project, '', 'antigravity')
    await started(servers)
    servers[0].handlers['session/prompt'] = () => {
      throw new Error('RESOURCE_EXHAUSTED: weekly quota exceeded')
    }
    mgr.send(id, '작업')
    await started(servers, 2)
    expect(servers[0].closed).toBe(true)
    expect(servers[1].env['USERPROFILE']).toBe(path.join(dir, 'agy', 'g2'))
    expect(servers[1].requests('session/resume')[0].params.sessionId).toBe('sess-1') // 이어가기 시도
    await vi.waitFor(() => expect(servers[1].requests('session/prompt')).toHaveLength(1))
    expect(prompts(servers[1])).toEqual(['공통 이어서'])
    expect(store.data.activeAntigravityAccountId).toBe('g2')
    expect(store.data.antigravityAccounts![0].limitedUntil).toBeGreaterThan(Date.now())
    expect(fs.readFileSync(path.join(dir, 'agy', 'g2', '.gemini', 'antigravity-cli', 'conversations', 'sess-1.pb'), 'utf-8')).toBe('data')
    // Claude 계정은 그대로
    expect(store.data.activeAccountId).toBe('c1')
    expect(store.data.accounts![0].limitedUntil).toBeUndefined()
    expect(store.data.logs[project].map((l) => l.kind)).toEqual(expect.arrayContaining(['limit_reached', 'account_switch']))
    mgr.shutdown()
  })

  it('공통 자동 전환이 꺼져 있으면 전환하지 않고 그 계정의 초기화까지 대기한다', async () => {
    const { mgr, project, servers, store } = setup({ autoSwitch: false })
    const id = mgr.create(project, '', 'antigravity')
    await started(servers)
    servers[0].handlers['session/prompt'] = () => {
      throw new Error('quota exceeded')
    }
    mgr.send(id, '작업')
    await vi.waitFor(() => expect(mgr.metas(project)[0].status).toBe('waiting_limit'))
    expect(servers).toHaveLength(1)
    expect(store.data.activeAntigravityAccountId).toBe('g1')
    mgr.shutdown()
  })

  it('공통 자동 재개가 꺼져 있으면 대기하지 않고 한도 상태로 멈춘다', async () => {
    const { mgr, project, servers } = setup({ autoSwitch: false, autoResume: false })
    const id = mgr.create(project, '', 'antigravity')
    await started(servers)
    servers[0].handlers['session/prompt'] = () => {
      throw new Error('quota exceeded')
    }
    mgr.send(id, '작업')
    await vi.waitFor(() => expect(mgr.metas(project)[0].status).toBe('limited'))
    mgr.shutdown()
  })

  it('한도 오류 문구를 몰라도, 실패한 턴 뒤 사용량 조회에 가득 찬 구간이 있으면 한도로 보고 초기화 시각까지 대기한다', async () => {
    const reset = Date.now() + 2 * 3600_000
    const { mgr, project, servers, store } = setup({ autoSwitch: false }, () => usageJson(0, new Date(reset).toISOString()))
    const id = mgr.create(project, '', 'antigravity')
    await started(servers)
    servers[0].handlers['session/prompt'] = () => {
      throw new Error('internal error 7') // 한도를 알리는 문구가 아니다
    }
    mgr.send(id, '작업')
    await vi.waitFor(() => expect(mgr.metas(project)[0].status).toBe('waiting_limit'))
    expect(store.data.antigravityAccounts![0].limitedUntil).toBe(reset)
    expect(mgr.items(id).some((i) => i.text.startsWith('실행 실패'))).toBe(false)
    mgr.shutdown()
  })

  it('한도가 아닌 실패는 실패 안내만 남기고 유휴로 돌아간다', async () => {
    const { mgr, project, servers, store } = setup()
    const id = mgr.create(project, '', 'antigravity')
    await started(servers)
    servers[0].handlers['session/prompt'] = () => {
      throw new Error('internal error 7')
    }
    mgr.send(id, '작업')
    await vi.waitFor(() => expect(mgr.items(id).some((i) => i.text === '실행 실패: internal error 7')).toBe(true))
    await vi.waitFor(() => expect(mgr.metas(project)[0].status).toBe('idle'))
    expect(store.data.antigravityAccounts![0].limitedUntil).toBeUndefined()
    mgr.shutdown()
  })

  it('초기화 시각이 오면 자동 재개: 한도를 푼 뒤 같은 계정에서 재개 메시지를 보낸다', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const reset = Date.now() + 120_000
    const { mgr, project, servers } = setup({ autoSwitch: false, resumeMessage: '다시 시작' }, () => usageJson(0, new Date(reset).toISOString()))
    const id = mgr.create(project, '', 'antigravity')
    await vi.waitFor(() => expect(servers.length).toBe(1), { timeout: 2000, interval: 5 })
    await vi.waitFor(() => expect(servers[0].requests('session/new')).toHaveLength(1), { timeout: 2000, interval: 5 })
    servers[0].handlers['session/prompt'] = () => {
      throw new Error('quota exceeded')
    }
    mgr.send(id, '작업')
    await vi.waitFor(() => expect(mgr.metas(project)[0].status).toBe('waiting_limit'), { timeout: 2000, interval: 5 })
    servers[0].handlers['session/prompt'] = () => ({ stopReason: 'end_turn' })
    await vi.advanceTimersByTimeAsync(130_000)
    await vi.waitFor(() => expect(servers.some((s) => prompts(s).includes('다시 시작'))).toBe(true), { timeout: 2000, interval: 5 })
    mgr.shutdown()
  })
})

describe('Antigravity 재시작 후 이어가기·계정 전환', () => {
  it('저장된 세션 id로 session/resume을 시도하고, 새 세션이 열리면 id를 갱신한다', async () => {
    const { mgr, project, store, servers } = setup()
    const id = mgr.create(project, '', 'antigravity')
    await started(servers)
    mgr.shutdown()
    // 앱을 다시 켠 것처럼: 같은 저장소에서 새 매니저로 에이전트를 시작
    const again = setup()
    again.store.data.agents = store.data.agents
    again.store.data.projects = store.data.projects
    const agent = again.store.findAgent(id)!.agent
    expect(agent.sessionId).toBe('sess-1')
    again.servers.length = 0
    again.mgr.startProject(project)
    await started(again.servers)
    expect(again.servers[0].requests('session/resume')[0].params).toMatchObject({ sessionId: 'sess-1', cwd: project })
    again.mgr.shutdown()
  })

  it('계정을 바꾸면 Antigravity 에이전트만 새 계정 폴더로 다시 시작한다', async () => {
    const { mgr, project, servers, store } = setup()
    const agyId = mgr.create(project, '제미나이', 'antigravity')
    store.data.activeAccountId = undefined
    mgr.create(project, '클로드', 'claude')
    await started(servers)
    store.data.activeAntigravityAccountId = 'g2'
    mgr.restartAll('antigravity')
    await started(servers, 2)
    expect(servers[0].closed).toBe(true)
    expect(servers[1].env['USERPROFILE']).toContain('g2')
    expect(store.findAgent(agyId)?.agent.provider).toBe('antigravity')
    mgr.shutdown()
  })
})

describe('Antigravity 시작 실패', () => {
  it('agy를 찾을 수 없으면 에이전트에 설치 필요 안내를 남기고 오류 상태가 된다', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'am-agy-miss-'))
    const project = path.join(dir, 'proj')
    fs.mkdirSync(project)
    const store = new Store(path.join(dir, 'state.json'))
    store.data.projects = [project]
    store.data.antigravityAccounts = [{ id: 'g1', name: '계정 1', configDir: path.join(dir, 'g1'), loggedIn: true }]
    store.data.activeAntigravityAccountId = 'g1'
    const agy = new AntigravityAccountService(store, dir, { resolve: () => undefined, realHome: dir })
    const mgr = new AgentManager(store, new AccountService(store, dir), { onToolStart: vi.fn(), onToolEnd: vi.fn(), clearAgent: vi.fn() } as never, { snapshot: vi.fn(), push: vi.fn() }, undefined, undefined, { urlFor: async () => '', forget: vi.fn(), close: vi.fn() }, agy, (a, cwd) => agy.connect(a, cwd))
    const id = mgr.create(project, '', 'antigravity')
    await vi.waitFor(() => expect(mgr.metas(project)[0].status).toBe('error'))
    expect(mgr.items(id).some((i) => i.text.includes('설치 필요'))).toBe(true)
    const count = mgr.items(id).length
    mgr.startProject(project) // 앱을 다시 켠 것처럼 세션을 다시 시작해도 같은 오류는 쌓이지 않는다
    await new Promise((r) => setTimeout(r, 20))
    expect(mgr.items(id)).toHaveLength(count)
    mgr.shutdown()
  })
})

describe('Antigravity 서브에이전트', () => {
  const SUB1 = 'bf87ba6e-3d0b-4330-81f6-8abdce38fa04'
  const SUB2 = '6beb2272-dd71-4eef-9415-4a86440bf922'
  /** 실제 agy 1.6.2가 계정 폴더에 남기는 형식 */
  function brainOf(dir: string) {
    const root = path.join(dir, 'agy', 'g1', '.gemini', 'antigravity-cli', 'brain')
    const write = (conv: string, file: string, value: string): void => {
      const p = path.join(root, conv, '.system_generated', file)
      fs.mkdirSync(path.dirname(p), { recursive: true })
      fs.writeFileSync(p, value)
    }
    let seq = 0
    const record = (parent: string, child: string, role: string): void =>
      write(parent, `subagents/${child}.json`, JSON.stringify({ conversationId: child, subagentDescriptor: { typeName: 'self', role }, state: 'SUBAGENT_STATE_ALIVE' }))
    return {
      record,
      spawn: (parent: string, child: string, role: string, prompt: string): void => {
        record(parent, child, role)
        write(child, `messages/m${++seq}.json`, JSON.stringify({ sender: parent, recipient: child, content: prompt }))
      },
      answer: (conv: string, text: string): void => write(conv, 'logs/transcript.jsonl', JSON.stringify({ type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-high', content: text }) + '\n'),
      idle: (parent: string, child: string, last: string): void =>
        write(parent, `messages/m${++seq}.json`, JSON.stringify({ sender: 'system', recipient: parent, content: `Subagent ${child} has gone idle. This was the subagent's most recent response: ${last}`, sourceMetadata: { conversationId: child } }))
    }
  }
  const tool = (id: string, command: string) => ({ sessionUpdate: 'tool_call', toolCallId: id, name: 'run_command', kind: 'execute', title: command, status: 'pending', rawInput: { CommandLine: command } })

  it('상위·서브·중첩 서브의 작업이 각자에게 귀속되고 지시·응답·모델·종료가 서브 대화에 남는다', async () => {
    const { mgr, project, servers, files, dir } = setup()
    const brain = brainOf(dir)
    const id = mgr.create(project, '상위', 'antigravity')
    await started(servers)
    servers[0].hold.add('session/prompt')
    mgr.send(id, '일해')
    await vi.waitFor(() => expect(servers[0].requests('session/prompt')).toHaveLength(1))

    brain.spawn('sess-1', SUB1, 'First Helper', 'TASK_ONE')
    brain.spawn(SUB1, SUB2, 'Second Helper', 'TASK_TWO')
    servers[0].update(tool('c037c68e-4e93-42ba-9a91-5132826bc257', 'echo MAIN'))
    servers[0].update(tool(`${SUB2}:a0beaf5a`, 'echo SUB2')) // 중첩 서브의 호출이 먼저 와도 부모부터 만든다
    servers[0].update(tool(`${SUB1}:2af88c96`, 'echo SUB1'))
    await flush()

    const subs = mgr.metas(project)[0].subagents
    expect(subs.map((s) => [s.id, s.description, s.parentId, s.status])).toEqual([
      [SUB1, 'First Helper', undefined, 'running'],
      [SUB2, 'Second Helper', SUB1, 'running']
    ])
    const tools = (of: string): string[] => mgr.items(of).filter((i) => i.kind === 'tool').map((i) => i.text)
    expect(tools(id)).toEqual(['echo MAIN'])
    expect(tools(SUB1)).toEqual(['echo SUB1'])
    expect(tools(SUB2)).toEqual(['echo SUB2'])
    expect(files.onToolStart.mock.calls.map((c) => [(c[3] as { command: string }).command, c[5]])).toEqual([['echo MAIN', undefined], ['echo SUB2', SUB2], ['echo SUB1', SUB1]])

    brain.answer(SUB2, 'SUB2_DONE')
    brain.idle(SUB1, SUB2, 'SUB2_DONE')
    brain.answer(SUB1, 'SUB1_DONE')
    brain.idle('sess-1', SUB1, 'SUB1_DONE')
    servers[0].release('session/prompt', { stopReason: 'end_turn' })
    await vi.waitFor(() => expect(mgr.metas(project)[0].status).toBe('idle'))

    expect(mgr.metas(project)[0].subagents.map((s) => [s.status, s.model, s.effort])).toEqual([['completed', 'gemini-4-neon', 'high'], ['completed', 'gemini-4-neon', 'high']])
    const talk = (of: string): [string, string, string | undefined][] => mgr.items(of).filter((i) => i.kind !== 'tool').map((i) => [i.kind, i.text, i.from])
    expect(talk(SUB1)).toEqual([['peer', 'TASK_ONE', '상위'], ['peer', 'SUB2_DONE', 'Second Helper']]) // 보고한 답은 전송 카드로만 보인다
    expect(talk(SUB2)).toEqual([['peer', 'TASK_TWO', 'First Helper']])
    expect(mgr.items(SUB2).at(-1)).toMatchObject({ kind: 'tool', tool: 'send_message', input: { Message: 'SUB2_DONE' } })
    // 최상위 서브의 보고는 Claude처럼 메인 대화에 한 번 보인다
    expect(mgr.items(id).filter((i) => i.text === 'SUB1_DONE').map((i) => [i.kind, i.from])).toEqual([['peer', 'First Helper']])
    mgr.shutdown()
  })

  it('도구 호출이 기록보다 먼저 와 이름 없이 알린 서브는 기록을 읽으면 이름·상위를 채운다', async () => {
    const { mgr, project, servers, dir } = setup()
    const brain = brainOf(dir)
    const id = mgr.create(project, '', 'antigravity')
    await started(servers)
    servers[0].hold.add('session/prompt')
    mgr.send(id, '일해')
    await vi.waitFor(() => expect(servers[0].requests('session/prompt')).toHaveLength(1))
    servers[0].update(tool(`${SUB1}:a`, 'echo SUB1'))
    servers[0].update(tool(`${SUB2}:b`, 'echo SUB2'))
    await flush()
    expect(mgr.subagentName(id, SUB2)).toBe('서브에이전트')

    brain.spawn('sess-1', SUB1, 'First Helper', 'T1')
    brain.spawn(SUB1, SUB2, 'Second Helper', 'T2')
    servers[0].update(tool(`${SUB1}:c`, 'echo AGAIN'))
    await flush()
    expect(mgr.metas(project)[0].subagents.map((s) => [s.description, s.parentId, s.status])).toEqual([['First Helper', undefined, 'running'], ['Second Helper', SUB1, 'running']])
    servers[0].release('session/prompt', { stopReason: 'end_turn' })
    await vi.waitFor(() => expect(mgr.metas(project)[0].status).toBe('idle'))
    mgr.shutdown()
  })

  it.each([['역할이 없는 self', ''], ['역할이 있는 self', 'Helper']])('새 턴이 지운 서브는 이름 기록이 늦게 보여도 되살아나지 않는다(%s)', async (_label, role) => {
    const { mgr, project, servers, dir } = setup()
    const brain = brainOf(dir)
    const id = mgr.create(project, '', 'antigravity')
    await started(servers)
    servers[0].hold.add('session/prompt')
    mgr.send(id, '일해')
    await vi.waitFor(() => expect(servers[0].requests('session/prompt')).toHaveLength(1))
    servers[0].update(tool(`${SUB1}:a`, 'echo SUB1'))
    await flush()
    servers[0].release('session/prompt', { stopReason: 'end_turn' })
    await vi.waitFor(() => expect(mgr.metas(project)[0].status).toBe('idle'))
    mgr.send(id, '다음')
    await vi.waitFor(() => expect(servers[0].requests('session/prompt')).toHaveLength(2))
    expect(mgr.metas(project)[0].subagents).toEqual([])

    brain.record('sess-1', SUB1, role)
    servers[0].update(tool('main-call', 'echo MAIN')) // 기록을 훑게 한다
    await new Promise((r) => setTimeout(r, 900))
    expect(mgr.metas(project)[0].subagents).toEqual([])

    servers[0].update(tool(`${SUB1}:b`, 'echo AGAIN'))
    await flush()
    expect(mgr.metas(project)[0].subagents).toMatchObject([{ id: SUB1, description: role, status: 'running' }])
    servers[0].release('session/prompt', { stopReason: 'end_turn' })
    await vi.waitFor(() => expect(mgr.metas(project)[0].status).toBe('idle'))
    mgr.shutdown()
  })

  it('역할이 없는 self 서브의 이름 기록은 한 번만 읽고 한 번만 알린다', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-brain-'))
    const brain = brainOf(dir)
    const events: { kind: string }[] = []
    const subs = new AgySubagents(path.join(dir, 'agy', 'g1', '.gemini', 'antigravity-cli', 'brain'), (e) => events.push(e))
    subs.begin('sess-1')
    subs.sawTool(SUB1) // 기록보다 먼저 온 도구 호출
    brain.record('sess-1', SUB1, '')
    for (let i = 0; i < 3; i++) subs.scan()
    expect(events.map((e) => e.kind)).toEqual(['subagent', 'subName'])
  })

  it('끝 알림이 없으면 상위 턴이 끝날 때 끝낸다', async () => {
    const { mgr, project, servers, dir } = setup()
    const brain = brainOf(dir)
    const id = mgr.create(project, '', 'antigravity')
    await started(servers)
    servers[0].hold.add('session/prompt')
    mgr.send(id, '일해')
    await vi.waitFor(() => expect(servers[0].requests('session/prompt')).toHaveLength(1))
    brain.spawn('sess-1', SUB1, 'Helper', 'T')
    servers[0].update(tool(`${SUB1}:x`, 'echo SUB1'))
    await flush()
    expect(mgr.metas(project)[0].subagents[0].status).toBe('running')
    servers[0].release('session/prompt', { stopReason: 'end_turn' })
    await vi.waitFor(() => expect(mgr.metas(project)[0].subagents[0].status).toBe('completed'))
    mgr.shutdown()
  })
})

describe('Antigravity 서브에이전트 모델·추론 강도', () => {
  it('기록 파일의 모델이 서브·중첩 서브의 SubagentMeta에 계열과 강도로 담긴다(강도 없는 모델은 강도 없음)', async () => {
    const { mgr, project, servers, dir } = setup()
    const id = mgr.create(project, '', 'antigravity')
    await started(servers)
    servers[0].hold.add('session/prompt')
    mgr.send(id, '일해')
    await vi.waitFor(() => expect(servers[0].requests('session/prompt')).toHaveLength(1))
    const write = (conv: string, file: string, value: unknown): void => {
      const p = path.join(dir, 'agy', 'g1', '.gemini', 'antigravity-cli', 'brain', conv, '.system_generated', file)
      fs.mkdirSync(path.dirname(p), { recursive: true })
      fs.writeFileSync(p, JSON.stringify(value) + '\n')
    }
    const child = (parent: string, name: string, model: string): void => {
      write(parent, `subagents/${name}.json`, { subagentDescriptor: { typeName: 'self', role: name } })
      write(name, 'logs/transcript.jsonl', { type: 'PLANNER_RESPONSE', content: '답', model })
    }
    child('sess-1', 's1', 'gemini-4-neon-low')
    child('s1', 's2', 'claude-opus-5-5-thinking')
    servers[0].release('session/prompt', { stopReason: 'end_turn' })
    await vi.waitFor(() => expect(mgr.metas(project)[0].subagents).toHaveLength(2))
    const [s1, s2] = mgr.metas(project)[0].subagents
    expect(s1).toMatchObject({ id: 's1', model: 'gemini-4-neon', effort: 'low' })
    expect(s2).toMatchObject({ id: 's2', model: 'claude-opus-5-5-thinking', parentId: 's1' })
    expect(s2.effort).toBeUndefined()
    mgr.shutdown()
  })
})
