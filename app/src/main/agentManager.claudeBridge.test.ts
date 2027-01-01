import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { DEFAULT_SETTINGS } from '../shared/types'

const captured: { options?: any } = {}
vi.mock('@anthropic-ai/claude-agent-sdk', async (orig) => ({
  ...(await orig<typeof import('@anthropic-ai/claude-agent-sdk')>()),
  query: ({ options }: { options: unknown }) => {
    captured.options = options
    return Object.assign((async function* () { await new Promise(() => undefined) })(), { close: () => undefined, interrupt: async () => undefined, getContextUsage: async () => ({}), supportedModels: async () => [{ value: 'opus', resolvedModel: 'claude-opus-5-5', displayName: 'Opus' }] })
  }
}))

const { AgentManager } = await import('./agentManager')
const { ClaudeAccountService } = await import('./claude/accountService')
const { Store } = await import('./store')

describe('Claude 에이전트의 에이전트 간 메시지 도구', () => {
  it('세션에 앱의 MCP 서버를 붙이고 승인 없이 허용하며, 도구 호출은 이 에이전트를 보낸 쪽으로 중계된다', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'am-cb-'))
    const project = path.join(dir, 'proj')
    fs.mkdirSync(project)
    const store = new Store(path.join(dir, 'state.json'))
    store.data.projects = [project]
    store.data.settings = { ...DEFAULT_SETTINGS }
    store.data.accounts = [{ id: 'c1', name: '계정 1', configDir: path.join(dir, 'c1'), loggedIn: true }]
    store.data.activeAccountId = 'c1'
    const claude = new ClaudeAccountService(store, path.join(dir, 'claude'))
    const mgr = new AgentManager(store, claude, { clearAgent: vi.fn() } as never, { snapshot: vi.fn(), push: vi.fn() })
    const relay = vi.spyOn(mgr, 'relay').mockReturnValue({ ok: true, text: '전달함' })
    const id = mgr.create(project, '리뷰어', 'claude')
    const opts = captured.options
    expect(opts.allowedTools).toContain('mcp__agentspace__send_to_agent')
    expect(opts.allowedTools).toContain('mcp__agentspace__list_agents')
    expect(Object.keys(opts.mcpServers)).toEqual(['agentspace'])
    // 승인 카드: 앱 도구는 바로 허용, 다른 도구는 승인 요청으로 올라간다
    const o = { signal: new AbortController().signal, suggestions: undefined }
    await expect(opts.canUseTool('mcp__agentspace__send_to_agent', { to: 'B', message: 'x' }, o)).resolves.toEqual({ behavior: 'allow', updatedInput: { to: 'B', message: 'x' } })
    await expect(opts.canUseTool('mcp__agentspace__list_agents', {}, o)).resolves.toEqual({ behavior: 'allow', updatedInput: {} })
    expect(mgr.metas(project)[0].approvals ?? []).toHaveLength(0)
    void opts.canUseTool('Bash', { command: 'ls' }, o)
    expect(mgr.metas(project)[0].approvals).toHaveLength(1)
    // 인프로세스 MCP 서버를 실제로 호출
    const [a, b] = InMemoryTransport.createLinkedPair()
    await opts.mcpServers.agentspace.instance.connect(b)
    const client = new Client({ name: 't', version: '1' })
    await client.connect(a)
    const res = await client.callTool({ name: 'send_to_agent', arguments: { to: '작업자', message: '봐줘' } })
    expect(res.content).toEqual([{ type: 'text', text: '전달함' }])
    expect(relay).toHaveBeenCalledWith(id, '작업자', '봐줘')
    const listed = await client.callTool({ name: 'list_agents', arguments: {} })
    expect(listed.content).toEqual([{ type: 'text', text: '- 리뷰어 (Claude Code, idle) (나)' }])
    // 모델 목록(별칭 → 실제 모델 id)을 받아 둔다
    await vi.waitFor(() => expect(mgr.claudeModelList()).toEqual([{ value: 'opus', resolvedModel: 'claude-opus-5-5', displayName: 'Opus' }]))
    mgr.shutdown()
  })
});
