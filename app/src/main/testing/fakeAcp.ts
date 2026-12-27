import type { RpcTransport } from '../codex/rpc'

type Handler = (params: any) => unknown

/**
 * 테스트용 가짜 `agy acp` 서버(ACP, JSON-RPC 2.0). 클라이언트가 보낸 요청에 handlers로 응답하고(기본 응답 포함),
 * update로 session/update 알림을, ask로 서버가 보내는 요청(session/request_permission)을 흉내 낸다.
 */
export class FakeAcpServer implements RpcTransport {
  /** 클라이언트가 보낸 모든 메시지 */
  sent: { jsonrpc?: string; id?: number | string; method?: string; params?: any; result?: any; error?: any }[] = []
  closed = false
  /** 실제 프로세스가 아니므로 pid가 없다(종료 때 엉뚱한 프로세스를 죽이지 않게) */
  readonly pid = undefined
  handlers: Record<string, Handler> = {}
  /** 요청마다 응답을 미룬다(method -> 응답을 꺼내는 함수). 턴이 진행 중인 상태를 만든다 */
  private held = new Map<string, { id: number | string; resolve(result: unknown): void }>()
  hold = new Set<string>()
  sessionId = 'sess-1'
  private lineCb: (l: string) => void = () => undefined
  private closeCb: (e?: Error) => void = () => undefined
  private waiting = new Map<number, (m: { result?: unknown; error?: { message?: string } }) => void>()
  private seq = 1000

  constructor(
    public args: string[] = [],
    public env: NodeJS.ProcessEnv = {}
  ) {}

  send(line: string): void {
    const m = JSON.parse(line)
    this.sent.push(m)
    if (m.method && m.id !== undefined) {
      queueMicrotask(() => {
        if (this.hold.has(m.method)) {
          this.held.set(m.method, { id: m.id, resolve: (result) => this.lineCb(JSON.stringify({ jsonrpc: '2.0', id: m.id, result })) })
          return
        }
        try {
          this.lineCb(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: this.respond(m.method, m.params) }))
        } catch (e) {
          this.lineCb(JSON.stringify({ jsonrpc: '2.0', id: m.id, error: { code: -32000, message: (e as Error).message } }))
        }
      })
    } else if (m.id !== undefined && !m.method) {
      this.waiting.get(m.id)?.(m)
      this.waiting.delete(m.id)
    }
  }

  /** 응답을 미뤄 둔 요청(hold)에 결과를 돌려준다 */
  release(method: string, result: unknown = {}): void {
    const h = this.held.get(method)
    this.held.delete(method)
    h?.resolve(result)
  }

  /** 응답을 미뤄 둔 요청에 오류를 돌려준다 */
  fail(method: string, message: string): void {
    const h = this.held.get(method)
    this.held.delete(method)
    if (h) this.lineCb(JSON.stringify({ jsonrpc: '2.0', id: h.id, error: { code: -32000, message } }))
  }

  private respond(method: string, params: unknown): unknown {
    const h = this.handlers[method]
    if (h) return h(params)
    switch (method) {
      case 'initialize':
        return { protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {}, close: {}, load: {}, list: {} }, mcpCapabilities: { http: true } }, agentInfo: { name: 'Antigravity ACP Server', version: '1.6.1' }, authMethods: [] }
      case 'session/new':
        return { sessionId: this.sessionId, modes: { currentModeId: 'default', availableModes: [{ id: 'default', name: 'Default' }, { id: 'accept-edits', name: 'Accept edits' }, { id: 'auto', name: 'Auto' }, { id: 'plan', name: 'Plan' }] }, models: { currentModelId: 'gemini-fake', availableModels: [{ modelId: 'gemini-fake', name: 'Gemini Fake' }] } }
      case 'session/resume':
        throw new Error('Session not found: ' + String((params as { sessionId?: string })?.sessionId)) // 실제 서버도 기록이 없으면 이렇게 실패한다
      case 'session/prompt':
        return { stopReason: 'end_turn' }
      default:
        return null
    }
  }

  onLine(cb: (line: string) => void): void {
    this.lineCb = cb
  }

  onClose(cb: (error?: Error) => void): void {
    this.closeCb = cb
  }

  kill(): void {
    if (this.closed) return
    this.closed = true
    this.closeCb()
  }

  /** session/update 알림 */
  update(update: unknown, sessionId = this.sessionId): void {
    this.lineCb(JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update } }))
  }

  /** 서버가 클라이언트에 요청을 보내고 응답을 기다린다 */
  ask(method: string, params: unknown): Promise<{ result?: any; error?: { message?: string } }> {
    const id = ++this.seq
    return new Promise((resolve) => {
      this.waiting.set(id, resolve)
      this.lineCb(JSON.stringify({ jsonrpc: '2.0', id, method, params }))
    })
  }

  /** 클라이언트가 보낸 요청(method) 목록 */
  requests(method: string): { params: any }[] {
    return this.sent.filter((m) => m.method === method && m.id !== undefined).map((m) => ({ params: m.params }))
  }

  /** 클라이언트가 보낸 알림(method) 목록 */
  notifications(method: string): { params: any }[] {
    return this.sent.filter((m) => m.method === method && m.id === undefined).map((m) => ({ params: m.params }))
  }
}
