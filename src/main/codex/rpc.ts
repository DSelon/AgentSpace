import { spawn, type ChildProcess } from 'node:child_process'
import readline from 'node:readline'
import { resolveCodexEnvPath, resolveCodexPath } from '../codexPath'

/** app-server와 줄 단위 JSON을 주고받는 통로. 실제는 자식 프로세스의 stdio, 테스트에서는 가짜 서버 */
export interface RpcTransport {
  send(line: string): void
  onLine(cb: (line: string) => void): void
  onClose(cb: (error?: Error) => void): void
  kill(): void
  readonly pid?: number
}

export type ServerRequestHandler = (method: string, params: unknown) => Promise<unknown>

interface Pending {
  resolve(v: unknown): void
  reject(e: Error): void
  timer?: NodeJS.Timeout
}

const DEFAULT_TIMEOUT_MS = 30_000

export interface RpcOptions {
  /** 메시지마다 "jsonrpc": "2.0"을 붙인다(ACP는 JSON-RPC 2.0을 요구한다). Codex app-server는 붙이지 않는다 */
  jsonrpc?: boolean
  /** 오류 문구에 쓰는 제품 이름(기본 Codex) */
  label?: string
}

/** 줄 단위 JSON-RPC(stdio) 클라이언트. `codex app-server`와 `agy acp`(ACP)가 함께 쓴다. 요청 응답, 서버 알림, 서버가 보내는 요청(승인·질문)을 처리한다 */
export class CodexRpc {
  private seq = 0
  private pending = new Map<number, Pending>()
  private notifyCb: (method: string, params: unknown) => void = () => undefined
  private requestCb: ServerRequestHandler = async () => {
    throw new Error('처리하지 않는 요청입니다.')
  }
  private closeCb: (error?: Error) => void = () => undefined
  closed = false
  private label: string
  private envelope: Record<string, string>

  constructor(
    private transport: RpcTransport,
    options: RpcOptions = {}
  ) {
    this.label = options.label ?? 'Codex'
    this.envelope = options.jsonrpc ? { jsonrpc: '2.0' } : {}
    transport.onLine((line) => this.receive(line))
    transport.onClose((error) => {
      this.closed = true
      for (const p of this.pending.values()) {
        clearTimeout(p.timer)
        p.reject(error ?? new Error(`${this.label} 프로세스가 종료되었습니다.`))
      }
      this.pending.clear()
      this.closeCb(error)
    })
  }

  get pid(): number | undefined {
    return this.transport.pid
  }

  onNotification(cb: (method: string, params: unknown) => void): void {
    this.notifyCb = cb
  }

  /** 서버가 보낸 요청(승인, 질문 등)을 처리한다. 반환값이 result, 던지면 error 응답이 된다 */
  onRequest(cb: ServerRequestHandler): void {
    this.requestCb = cb
  }

  onClose(cb: (error?: Error) => void): void {
    this.closeCb = cb
  }

  request<T = unknown>(method: string, params?: unknown, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<T> {
    if (this.closed) return Promise.reject(new Error(`${this.label} 프로세스가 종료되었습니다.`))
    const id = ++this.seq
    return new Promise<T>((resolve, reject) => {
      const entry: Pending = { resolve: resolve as (v: unknown) => void, reject }
      if (timeoutMs > 0) {
        entry.timer = setTimeout(() => {
          this.pending.delete(id)
          reject(new Error(`${this.label} 응답 시간 초과: ${method}`))
        }, timeoutMs)
        entry.timer.unref?.()
      }
      this.pending.set(id, entry)
      this.transport.send(JSON.stringify({ ...this.envelope, id, method, params }))
    })
  }

  notify(method: string, params?: unknown): void {
    if (!this.closed) this.transport.send(JSON.stringify({ ...this.envelope, method, params }))
  }

  /** initialize 요청과 initialized 알림(app-server가 요구하는 시작 절차) */
  async initialize(version: string): Promise<void> {
    await this.request('initialize', { clientInfo: { name: 'agentspace', title: 'AgentSpace', version }, capabilities: null })
    this.notify('initialized')
  }

  close(): void {
    if (this.closed) return
    this.transport.kill()
  }

  private receive(line: string): void {
    let msg: { id?: number | string; method?: string; params?: unknown; result?: unknown; error?: { message?: string } }
    try {
      msg = JSON.parse(line)
    } catch {
      return
    }
    if (typeof msg.method === 'string') {
      if (msg.id === undefined) this.notifyCb(msg.method, msg.params)
      else void this.serve(msg.id, msg.method, msg.params)
      return
    }
    if (typeof msg.id !== 'number') return
    const p = this.pending.get(msg.id)
    if (!p) return
    this.pending.delete(msg.id)
    clearTimeout(p.timer)
    if (msg.error) p.reject(new Error(msg.error.message ?? `${this.label} 오류`))
    else p.resolve(msg.result)
  }

  private async serve(id: number | string, method: string, params: unknown): Promise<void> {
    try {
      const result = await this.requestCb(method, params)
      this.transport.send(JSON.stringify({ ...this.envelope, id, result }))
    } catch (e) {
      this.transport.send(JSON.stringify({ ...this.envelope, id, error: { code: -32603, message: (e as Error).message } }))
    }
  }
}

/** 실제 `codex app-server` 프로세스를 띄운다. env에는 CODEX_HOME(계정 폴더)이 들어 있어야 한다 */
export function spawnCodexTransport(env: NodeJS.ProcessEnv, cwd?: string): RpcTransport {
  return spawnLineTransport(resolveCodexPath(), ['app-server'], resolveCodexEnvPath(env), cwd, 'codex')
}

/** 명령을 띄워 stdin/stdout으로 줄 단위 JSON을 주고받는 통로를 만든다(stderr는 버린다) */
export function spawnLineTransport(command: string, args: string[], env: NodeJS.ProcessEnv, cwd: string | undefined, name: string): RpcTransport {
  const child: ChildProcess = spawn(command, args, {
    cwd,
    env,
    stdio: ['pipe', 'pipe', 'ignore'],
    windowsHide: true
  })
  let lineCb: (l: string) => void = () => undefined
  let closeCb: (e?: Error) => void = () => undefined
  let closed = false
  const done = (e?: Error): void => {
    if (closed) return
    closed = true
    closeCb(e)
  }
  readline.createInterface({ input: child.stdout! }).on('line', (l) => lineCb(l))
  child.once('error', (e) => done(new Error(`${name}을(를) 실행할 수 없습니다: ${e.message}`)))
  child.once('exit', () => done())
  child.stdin!.on('error', () => undefined)
  return {
    send: (line) => child.stdin!.write(line + '\n'),
    onLine: (cb) => (lineCb = cb),
    onClose: (cb) => (closeCb = cb),
    kill: () => child.kill(),
    get pid() {
      return child.pid
    }
  }
}
