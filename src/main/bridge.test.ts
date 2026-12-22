import { afterEach, describe, expect, it } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { McpHub } from './bridge'

const hubs: McpHub[] = []
afterEach(() => hubs.splice(0).forEach((h) => h.close()))

async function connect(url: string): Promise<Client> {
  const client = new Client({ name: 'test', version: '1' })
  await client.connect(new StreamableHTTPClientTransport(new URL(url)))
  return client
}

describe('McpHub: Codex가 호출하는 로컬 MCP 서버', () => {
  it('send_to_agent 도구를 노출하고, 호출은 주소(토큰)에 묶인 보낸 에이전트 id로 중계된다', async () => {
    const calls: unknown[] = []
    const hub = new McpHub((from, to, message) => {
      calls.push({ from, to, message })
      return { ok: true, text: `${to}에게 전달` }
    }, (from) => ({ ok: true, text: `목록 for ${from}` }))
    hubs.push(hub)
    const [urlA, urlB] = [await hub.urlFor('A'), await hub.urlFor('B')]
    expect(urlA).not.toBe(urlB)
    expect(await hub.urlFor('A')).toBe(urlA) // 같은 에이전트는 같은 주소
    const client = await connect(urlA)
    const tools = (await client.listTools()).tools
    expect(tools.map((t) => t.name)).toEqual(['send_to_agent', 'list_agents'])
    // agy가 call_mcp_tool로 늦게 불러오지 않게 한다
    expect(tools.map((t) => t._meta)).toEqual([{ 'antigravity/alwaysLoad': true }, { 'antigravity/alwaysLoad': true }])
    const res = await client.callTool({ name: 'send_to_agent', arguments: { to: '작업자', message: '안녕' } })
    expect(res.content).toEqual([{ type: 'text', text: '작업자에게 전달' }])
    expect(res.isError).toBeUndefined()
    await (await connect(urlB)).callTool({ name: 'send_to_agent', arguments: { to: 'x', message: 'y' } })
    expect(calls).toEqual([{ from: 'A', to: '작업자', message: '안녕' }, { from: 'B', to: 'x', message: 'y' }])
    const listed = await client.callTool({ name: 'list_agents', arguments: {} })
    expect(listed.content).toEqual([{ type: 'text', text: '목록 for A' }]) // 호출자(토큰)에 묶인다
    await client.close()
  })

  it('중계가 실패하면 도구 오류로 사유를 돌려준다', async () => {
    const hub = new McpHub(() => ({ ok: false, text: "'없음' 에이전트가 없습니다." }), () => ({ ok: true, text: '' }))
    hubs.push(hub)
    const client = await connect(await hub.urlFor('A'))
    const res = await client.callTool({ name: 'send_to_agent', arguments: { to: '없음', message: 'x' } })
    expect(res.isError).toBe(true)
    expect(res.content).toEqual([{ type: 'text', text: "'없음' 에이전트가 없습니다." }])
    await client.close()
  })

  it('모르는 토큰이거나 에이전트가 사라지면 거절한다', async () => {
    const hub = new McpHub(() => ({ ok: true, text: '' }), () => ({ ok: true, text: '' }))
    hubs.push(hub)
    const url = await hub.urlFor('A')
    expect((await fetch(url.replace(/[0-9a-f]{32}$/, '0'.repeat(32)), { method: 'POST', body: '{}' })).status).toBe(404)
    hub.forget('A')
    expect((await fetch(url, { method: 'POST', body: '{}' })).status).toBe(404)
  })
});
