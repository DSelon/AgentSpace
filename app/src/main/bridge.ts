import http from 'node:http'
import { randomBytes } from 'node:crypto'
import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { z } from 'zod'
import { BRIDGE_SERVER, RUN_TOOL, WAIT_TOOL } from '../core/bridgeTools'

export { BRIDGE_SERVER, RUN_TOOL, WAIT_TOOL }

/** 도구 이름. Claude에서는 mcp__agentspace__send_to_agent로 보인다 */
export const BRIDGE_TOOL = 'send_to_agent'
export const CLAUDE_BRIDGE_TOOL = `mcp__${BRIDGE_SERVER}__${BRIDGE_TOOL}`
export const LIST_TOOL = 'list_agents'
/** 앱이 만든 도구 전부. 승인 없이 허용하는 목록(Claude allowedTools·canUseTool, Codex approval_mode, agy 승인 요청)은 모두 이것을 쓴다 */
export const BRIDGE_TOOLS = [BRIDGE_TOOL, LIST_TOOL, RUN_TOOL, WAIT_TOOL] as const
export const CLAUDE_BRIDGE_TOOLS: readonly string[] = BRIDGE_TOOLS.map((t) => `mcp__${BRIDGE_SERVER}__${t}`)
export const CLAUDE_RUN_TOOL = `mcp__${BRIDGE_SERVER}__${RUN_TOOL}`

const LIST_DESCRIPTION = '같은 프로젝트의 모든 에이전트(Claude Code·Codex·Antigravity)의 이름·제공자·상태를 돌려줍니다. send_to_agent로 보낼 수 있는 이름을 확인할 때 씁니다.'

const DESCRIPTION =
  '같은 프로젝트의 다른 에이전트(Claude Code, Codex, Antigravity)에게 메시지를 보냅니다. 받은 에이전트는 사용자 입력처럼 받아 처리하며, 답은 그 에이전트가 다시 이 도구로 보냅니다. 결과를 기다리지 않고 전달 여부만 돌려줍니다.'

/** 중계 결과: ok가 아니면 text가 오류 사유(모델에게 그대로 보인다) */
export interface RelayResult {
  ok: boolean
  text: string
}

export interface RunArgs {
  ai: 'claude' | 'codex' | 'antigravity'
  prompt: string
  model?: string
  effort?: string
  role?: string
  role_file?: string
  session?: string
  background?: boolean
}

/** 도구 호출을 누가 했는지 아는 값(AI마다 주는 것이 다르다)과 호출이 끊겼는지 */
export interface BridgeCall {
  /** Claude의 도구 호출 id */
  toolUseId?: string
  /** Codex의 threadId, agy의 conversation id(서브가 불렀으면 서브의 것) */
  conversation?: string
  signal?: AbortSignal
}

/** 앱 도구의 동작. from은 호출한 에이전트 id(도구로 부른 서브면 그 실행 id) */
export interface BridgeTools {
  relay(from: string, to: string, message: string): RelayResult
  /** 같은 프로젝트 에이전트 목록(호출자는 "(나)" 표시) */
  list(from: string): RelayResult
  run(from: string, args: RunArgs, call: BridgeCall): Promise<RelayResult>
  wait(from: string, session: string, call: BridgeCall): Promise<RelayResult>
}

function callOf(extra: unknown): BridgeCall {
  const e = (extra ?? {}) as { _meta?: Record<string, unknown>; signal?: AbortSignal }
  const text = (k: string): string | undefined => (typeof e._meta?.[k] === 'string' ? (e._meta[k] as string) : undefined)
  return { toolUseId: text('claudecode/toolUseId'), conversation: text('threadId') ?? text('antigravity.google/conversation_id'), signal: e.signal }
}

const RUN_DESCRIPTION = [
  '다른 AI(Claude Code·Codex·Antigravity)를 이 프로젝트에서 서브에이전트로 실행하고 답을 받습니다. 셸에서 agy·codex·claude를 직접 실행하지 말고 이 도구를 쓰세요.',
  '새 세션이면 model이 필요합니다. 지정한 모델·강도를 쓸 수 없으면 오류이며 다른 모델로 대체하지 않습니다.',
  '결과의 세션 id를 session에 주면 그 대화를 이어 씁니다.',
  '동시에 2개를 돌리려면 한 응답에서 두 번 부르거나, background: true로 시작한 뒤 wait_subagent로 각각 받으세요.',
  '결과가 "실행 중"이면 wait_subagent(session)으로 이어서 기다리세요. 결과를 받기 전에 턴을 끝내지 마세요.'
].join(' ')

const WAIT_DESCRIPTION = 'run_subagent로 시작한 실행이 끝날 때까지 기다려 결과를 돌려줍니다(이미 끝났으면 바로). "실행 중"이 돌아오면 다시 부르세요. 결과를 받기 전에 턴을 끝내지 마세요.'

const RUN_INPUT = {
  ai: z.enum(['claude', 'codex', 'antigravity']).describe('실행할 AI'),
  prompt: z.string().describe('지시'),
  model: z.string().optional().describe("모델 화면 이름 또는 id(예: 'Opus 5.6', 'Helium', 'gpt-6-luna'). 새 세션이면 필수"),
  effort: z.string().optional().describe('추론 강도. 없으면 그 모델의 기본값'),
  role: z.string().optional().describe("화면에 보일 역할 이름(예: 'reviewer')"),
  role_file: z.string().optional().describe('역할 지침 파일의 프로젝트 상대 경로. 앱이 읽어 지시 앞에 붙인다'),
  session: z.string().optional().describe('이전 결과의 세션 id. 주면 그 대화를 이어 쓴다'),
  background: z.boolean().optional().describe('true면 시작만 하고 바로 세션 id를 돌려준다')
}
const WAIT_INPUT = { session: z.string().describe('run_subagent가 돌려준 세션 id') }

/** agy는 MCP 도구를 call_mcp_tool로 늦게 불러온다. 메시지 도구는 처음부터 직접 부를 수 있게 한다 */
const ALWAYS_LOAD = { 'antigravity/alwaysLoad': true }

const textResult = (r: RelayResult): { content: { type: 'text'; text: string }[]; isError?: boolean } => ({ content: [{ type: 'text', text: r.text }], ...(r.ok ? {} : { isError: true }) })

/** Claude 세션용 인프로세스 MCP 서버. 보낸 쪽은 세션(에이전트)에 묶여 있다 */
export function claudeBridgeServer(agentId: string, tools: BridgeTools): ReturnType<typeof createSdkMcpServer> {
  // readOnlyHint는 파일을 안 바꾼다는 뜻이 아니라, Claude Code가 한 응답의 호출 2개를 동시에 실행하게 하는 조건이라 붙인다
  const parallel = { annotations: { readOnlyHint: true } }
  return createSdkMcpServer({
    name: BRIDGE_SERVER,
    tools: [
      tool(BRIDGE_TOOL, DESCRIPTION, { to: z.string().describe('받을 에이전트 이름'), message: z.string().describe('보낼 내용') }, async (args) => textResult(tools.relay(agentId, args.to, args.message))),
      tool(LIST_TOOL, LIST_DESCRIPTION, {}, async () => textResult(tools.list(agentId))),
      tool(RUN_TOOL, RUN_DESCRIPTION, RUN_INPUT, async (args, extra) => textResult(await tools.run(agentId, args, callOf(extra))), parallel),
      tool(WAIT_TOOL, WAIT_DESCRIPTION, WAIT_INPUT, async (args, extra) => textResult(await tools.wait(agentId, args.session, callOf(extra))), parallel)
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

  constructor(private tools: BridgeTools) {}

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
    const server = new McpServer({ name: BRIDGE_SERVER, version: '1.9.0' })
    server.registerTool(BRIDGE_TOOL, { description: DESCRIPTION, inputSchema: { to: z.string().describe('받을 에이전트 이름'), message: z.string().describe('보낼 내용') }, _meta: ALWAYS_LOAD }, async (args) => textResult(this.tools.relay(agentId, args.to, args.message)))
    server.registerTool(LIST_TOOL, { description: LIST_DESCRIPTION, _meta: ALWAYS_LOAD }, async () => textResult(this.tools.list(agentId)))
    server.registerTool(RUN_TOOL, { description: RUN_DESCRIPTION, inputSchema: RUN_INPUT, _meta: ALWAYS_LOAD }, async (args, extra) => textResult(await this.tools.run(agentId, args, callOf(extra))))
    server.registerTool(WAIT_TOOL, { description: WAIT_DESCRIPTION, inputSchema: WAIT_INPUT, _meta: ALWAYS_LOAD }, async (args, extra) => textResult(await this.tools.wait(agentId, args.session, callOf(extra))))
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
