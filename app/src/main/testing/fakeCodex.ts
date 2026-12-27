import type { RpcTransport } from '../codex/rpc'

type Handler = (params: unknown) => unknown

/**
 * 테스트용 가짜 codex app-server. 클라이언트가 보낸 요청에 handlers로 응답하고(기본 응답 포함),
 * notify로 서버 알림을, ask로 서버가 보내는 요청(승인·질문)을 흉내 낸다.
 */
export class FakeCodexServer implements RpcTransport {
  /** 클라이언트가 보낸 모든 메시지 */
  sent: { id?: number | string; method?: string; params?: any; result?: any; error?: any }[] = []
  closed = false
  /** 실제 프로세스가 아니므로 pid가 없다(종료 때 엉뚱한 프로세스를 죽이지 않게) */
  readonly pid = undefined
  handlers: Record<string, Handler> = {}
  private lineCb: (l: string) => void = () => undefined
  private closeCb: (e?: Error) => void = () => undefined
  private waiting = new Map<number, (m: { result?: unknown; error?: { message?: string } }) => void>()
  private seq = 1000

  constructor(public env: NodeJS.ProcessEnv = {}) {}

  send(line: string): void {
    const m = JSON.parse(line)
    this.sent.push(m)
    if (m.method && m.id !== undefined) {
      queueMicrotask(() => {
        try {
          const result = this.respond(m.method, m.params)
          this.lineCb(JSON.stringify({ id: m.id, result }))
        } catch (e) {
          this.lineCb(JSON.stringify({ id: m.id, error: { code: -32600, message: (e as Error).message } }))
        }
      })
    } else if (m.id !== undefined && !m.method) {
      this.waiting.get(m.id)?.(m)
      this.waiting.delete(m.id)
    }
  }

  private respond(method: string, params: unknown): unknown {
    const h = this.handlers[method]
    if (h) return h(params)
    switch (method) {
      case 'initialize':
        return { userAgent: 'fake', codexHome: this.env['CODEX_HOME'] ?? '', platformFamily: 'windows', platformOs: 'windows' }
      case 'thread/start':
        return { thread: { id: 'thread-1' }, model: 'gpt-fake' }
      case 'thread/resume':
        throw new Error('no rollout found for thread id ' + String((params as { threadId?: string })?.threadId)) // 실제 서버도 기록이 없으면 이렇게 실패한다
      case 'turn/start':
        return { turn: { id: 'turn-1' } }
      case 'account/read':
        return { account: { type: 'chatgpt', email: 'c@x.dev', planType: 'plus', workspaceName: null }, userId: null, requiresOpenaiAuth: true }
      case 'account/rateLimits/read':
        return { rateLimits: { primary: { usedPercent: 10, windowDurationMins: 300, resetsAt: Math.floor(Date.now() / 1000) + 3600 }, secondary: { usedPercent: 20, windowDurationMins: 10080, resetsAt: Math.floor(Date.now() / 1000) + 86400 } } }
      default:
        return {}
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

  /** 서버 알림 */
  notify(method: string, params: unknown): void {
    this.lineCb(JSON.stringify({ method, params }))
  }

  /** 서버가 클라이언트에 요청을 보내고 응답을 기다린다 */
  ask(method: string, params: unknown): Promise<{ result?: any; error?: { message?: string } }> {
    const id = ++this.seq
    return new Promise((resolve) => {
      this.waiting.set(id, resolve)
      this.lineCb(JSON.stringify({ id, method, params }))
    })
  }

  /** 클라이언트가 보낸 요청(method) 목록 */
  requests(method: string): { params: any }[] {
    return this.sent.filter((m) => m.method === method && m.id !== undefined).map((m) => ({ params: m.params }))
  }
}
