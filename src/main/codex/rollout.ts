import * as fs from 'node:fs'
import * as path from 'node:path'
import { rolloutEntry } from '../../core/codexRollout'
import type { AgentEvent } from '../../core/sdkMessages'

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null

interface Thread {
  file?: string
  /** 파일을 못 찾았을 때 sessions 전체를 다시 훑을 수 있는 시각 */
  searchAt?: number
  /** 읽은 바이트 수(줄 단위) */
  offset: number
  /** 이 thread의 에이전트 경로(/root, /root/a). session_meta를 읽기 전이나 multi-agent v1이면 없음 */
  agentPath?: string
  /** 자기 앞의 기록을 내보내는 중. 서브는 자기에게 온 첫 작업 지시부터다(그 앞은 상위 기록의 사본일 수 있다) */
  open: boolean
  /** 내보낸 도구 호출 id(결과를 짝짓는다) */
  tools: Set<string>
}

const RESCAN_MS = 10_000

const lastSegment = (agentPath: string): string => agentPath.split('/').pop() || '서브에이전트'

/**
 * 메인·서브 thread의 rollout을 따라 읽어, app-server 알림에 없는 메시지·도구를 이벤트로 낸다.
 * since보다 앞선 줄은 지난 대화라 내지 않는다(이어 열기에서 다시 나오지 않는다).
 */
export class CodexRollouts {
  private threads = new Map<string, Thread>()
  private main: { id: string; root: string; day: string } | undefined

  constructor(
    private since: number,
    private emit: (ev: AgentEvent) => void,
    /** 에이전트 경로의 thread id(알림에서 배운 것) */
    private threadOfPath: (agentPath: string) => string | undefined = () => undefined
  ) {}

  /** 메인 thread의 기록 파일. 서브의 기록은 같은 sessions 폴더(YYYY/MM/DD 아래)에서 찾는다 */
  setMain(id: string, file: string): void {
    this.main = { id, root: path.resolve(path.dirname(file), '../../..'), day: path.dirname(file) }
    this.threads.set(id, { file, offset: 0, open: true, tools: new Set(), agentPath: '/root' })
  }

  track(id: string): void {
    if (this.main && !this.threads.has(id)) this.threads.set(id, { offset: 0, open: false, tools: new Set() })
  }

  drain(): void {
    for (const [id, t] of this.threads) this.read(id, t)
  }

  /** 오늘과 메인 기록의 날짜 폴더를 먼저 보고, 없으면 RESCAN_MS마다 한 번만 sessions 전체를 훑는다 */
  private find(id: string, t: Thread): string | undefined {
    const { root, day } = this.main!
    const now = new Date()
    const two = (n: number): string => String(n).padStart(2, '0')
    const today = path.join(root, String(now.getFullYear()), two(now.getMonth() + 1), two(now.getDate()))
    const match = (f: string): boolean => f.endsWith(`-${id}.jsonl`)
    for (const dir of new Set([today, day])) {
      try {
        const hit = fs.readdirSync(dir).find(match)
        if (hit) return path.join(dir, hit)
      } catch {
        /* 아직 없는 날짜 폴더 */
      }
    }
    if (now.getTime() < (t.searchAt ?? 0)) return undefined
    t.searchAt = now.getTime() + RESCAN_MS
    try {
      const hit = fs.readdirSync(root, { recursive: true, encoding: 'utf-8' }).find(match)
      return hit ? path.join(root, hit) : undefined
    } catch {
      return undefined
    }
  }

  private read(id: string, t: Thread): void {
    t.file ??= this.find(id, t)
    if (!t.file) return
    let chunk: Buffer
    try {
      const size = fs.statSync(t.file).size
      if (size <= t.offset) return
      const fd = fs.openSync(t.file, 'r')
      try {
        chunk = Buffer.alloc(size - t.offset)
        chunk = chunk.subarray(0, fs.readSync(fd, chunk, 0, chunk.length, t.offset))
      } finally {
        fs.closeSync(fd)
      }
    } catch {
      return
    }
    const end = chunk.lastIndexOf(10) // 마지막 조각은 아직 쓰는 중일 수 있다
    if (end < 0) return
    t.offset += end + 1
    for (const line of chunk.subarray(0, end).toString('utf-8').split('\n')) this.line(id, t, line)
  }

  private line(id: string, t: Thread, line: string): void {
    let o: unknown
    try {
      o = JSON.parse(line)
    } catch {
      return
    }
    if (!isObj(o) || !isObj(o.payload)) return
    if (o.type === 'session_meta') {
      // 상위 기록을 물려받은 서브에는 상위의 session_meta도 뒤에 있다: 첫 줄(자기 것)만 본다
      if (t.agentPath === undefined && o.payload.id === id && typeof o.payload.agent_path === 'string') t.agentPath = o.payload.agent_path
      return
    }
    if (o.type !== 'response_item' || !t.agentPath) return
    const e = rolloutEntry(o.payload)
    if (!e) return
    if (e.type === 'message' && e.recipient !== t.agentPath) return
    if (e.type === 'message' && e.newTask) t.open = true
    if (!t.open || Date.parse(String(o.timestamp)) < this.since) return
    const sub = id === this.main!.id ? undefined : id
    if (e.type === 'message') {
      const sender = e.author === '/root' ? undefined : this.senderOf(e.author)
      const from = e.author === '/root' ? '' : lastSegment(e.author)
      this.emit({ kind: 'peer', from, text: e.text, unique: true, ...(sub ? { sub } : {}), ...(sender ? { fromTool: sender } : {}) })
    } else if (e.type === 'tool') {
      t.tools.add(e.id)
      this.emit({ kind: 'tool', name: e.name, summary: e.summary, input: e.input, id: e.id, passive: true, ...(sub ? { sub } : {}) })
    } else if (t.tools.delete(e.id)) this.emit({ kind: 'toolResult', id: e.id })
  }

  private senderOf(agentPath: string): string | undefined {
    return this.threadOfPath(agentPath) ?? [...this.threads].find(([, t]) => t.agentPath === agentPath)?.[0]
  }
}
