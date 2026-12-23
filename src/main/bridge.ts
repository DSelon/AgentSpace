import http from 'node:http'
import { randomBytes } from 'node:crypto'
import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { z } from 'zod'

/** 앱이 모든 제공자 에이전트에 노출하는 MCP 서버·도구 이름. Claude에서는 mcp__agentspace__send_to_agent로 보인다 */
export const BRIDGE_SERVER = 'agentspace'
export const BRIDGE_TOOL = 'send_to_agent'
export const CLAUDE_BRIDGE_TOOL = `mcp__${BRIDGE_SERVER}__${BRIDGE_TOOL}`
export const LIST_TOOL = 'list_agents'
export const CLAUDE_LIST_TOOL = `mcp__${BRIDGE_SERVER}__${LIST_TOOL}`

const LIST_DESCRIPTION = '같은 프로젝트의 모든 에이전트(Claude Code·Codex·Antigravity)의 이름·제공자·상태를 돌려줍니다. send_to_agent로 보낼 수 있는 이름을 확인할 때 씁니다.'

const DESCRIPTION =
  '같은 프로젝트의 다른 에이전트(Claude Code, Codex, Antigravity)에게 메시지를 보냅니다. 받은 에이전트는 사용자 입력처럼 받아 처리하며, 답은 그 에이전트가 다시 이 도구로 보냅니다. 결과를 기다리지 않고 전달 여부만 돌려줍니다.'

/** 중계 결과: ok가 아니면 text가 오류 사유(모델에게 그대로 보인다) */
export interface RelayResult {
  ok: boolean
  text: string
}

/** 보낸 에이전트 id, 받을 에이전트 이름, 내용 */
export type Relay = (fromAgentId: string, to: string, message: string) => RelayResult

/** 호출한 에이전트 id -> 같은 프로젝트 에이전트 목록(호출자는 "(나)" 표시) */
export type List = (fromAgentId: string) => RelayResult

/** agy는 MCP 도구를 call_mcp_tool로 늦게 불러온다. 메시지 도구는 처음부터 직접 부를 수 있게 한다 */
const ALWAYS_LOAD = { 'antigravity/alwaysLoad': true }

const textResult = (r: RelayResult): { content: { type: 'text'; text: string }[]; isError?: boolean } => ({ content: [{ type: 'text', text: r.text }], ...(r.ok ? {} : { isError: true }) })

/** Claude 세션용 인프로세스 MCP 서버. 보낸 쪽은 세션(에이전트)에 묶여 있다 */
export function claudeBridgeServer(agentId: string, relay: Relay, list: List): ReturnType<typeof createSdkMcpServer> {
  return createSdkMcpServer({
    name: BRIDGE_SERVER,
    tools: [
      tool(BRIDGE_TOOL, DESCRIPTION, { to: z.string().describe('받을 에이전트 이름'), message: z.string().describe('보낼 내용') }, async (args) => textResult(relay(agentId, args.to, args.message))),
      tool(LIST_TOOL, LIST_DESCRIPTION, {}, async () => textResult(list(agentId)))
    ]
  })
}

/**
 * Codex·Antigravity용 로컬 MCP 서버(streamable HTTP, 127.0.0.1). 에이전트마다 다른 주소(토큰)를 주어 누가 보냈는지 구분한다.
 * 요청마다 서버를 새로 만드는 stateless 방식이라 세션 상태를 들고 있지 않는다.
 */
export class McpHub {
  private server: http.Server | undefined
  private starting: Promise<number> | undefined
  /** 토큰 -> 에이전트 id */
  private tokens = new Map<string, string>()

  constructor(
    private relay: Relay,
    private list: List
  ) {}

  /** 이 에이전트가 Codex 설정(mcp_servers.agentspace.url)에 넣을 주소. 서버가 아직 없으면 연다 */
  async urlFor(agentId: string): Promise<string> {
    const port = await this.listen()
    let token = [...this.tokens].find(([, id]) => id === agentId)?.[0]
    if (!token) {
      token = randomBytes(16).toString('hex')
      this.tokens.set(token, agentId)
    }
    return `http://127.0.0.1:${port}/mcp/${token}`
  }

  /** 에이전트가 사라지면 그 주소를 무효로 한다 */
  forget(agentId: string): void {
    for (const [token, id] of this.tokens) if (id === agentId) this.tokens.delete(token)
  }

  close(): void {
    this.server?.close()
    this.server = undefined
    this.starting = undefined
    this.tokens.clear()
  }

  private listen(): Promise<number> {
    this.starting ??= new Promise<number>((resolve, reject) => {
      const server = http.createServer((req, res) => void this.handle(req, res))
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => resolve((server.address() as { port: number }).port))
      this.server = server
    })
    return this.starting
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const agentId = this.tokens.get(/^\/mcp\/([0-9a-f]+)$/.exec(req.url ?? '')?.[1] ?? '')
    if (!agentId) {
      res.writeHead(404).end()
      return
    }
    if (req.method !== 'POST') {
      res.writeHead(405, { Allow: 'POST' }).end() // stateless: 서버가 먼저 보내는 스트림(GET)·세션 종료(DELETE)는 쓰지 않는다
      return
    }
    const server = new McpServer({ name: BRIDGE_SERVER, version: '1.8.0' })
    server.registerTool(BRIDGE_TOOL, { description: DESCRIPTION, inputSchema: { to: z.string().describe('받을 에이전트 이름'), message: z.string().describe('보낼 내용') }, _meta: ALWAYS_LOAD }, async (args) => textResult(this.relay(agentId, args.to, args.message)))
    server.registerTool(LIST_TOOL, { description: LIST_DESCRIPTION, _meta: ALWAYS_LOAD }, async () => textResult(this.list(agentId)))
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
    res.on('close', () => {
      void transport.close()
      void server.close()
    })
    try {
      await server.connect(transport)
      await transport.handleRequest(req, res)
    } catch (e) {
      if (!res.headersSent) res.writeHead(500).end(String((e as Error).message))
    }
  }
}
