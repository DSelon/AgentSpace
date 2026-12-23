import * as fs from 'node:fs'
import * as path from 'node:path'
import { splitAgyModel } from '../../core/antigravityModels'
import type { AgentEvent } from '../../core/sdkMessages'

/**
 * Antigravity 서브에이전트 따라가기. ACP로는 서브의 도구 호출(toolCallId = `<서브 conversationId>:<호출 id>`)만 오므로, 이름·중첩·지시·
 * 응답·모델·종료는 agy가 계정 폴더에 남기는 기록(brain/<conversationId>/.system_generated)에서 읽는다(agy 1.6.2로 확인).
 * - subagents/<자식 id>.json: 자식과 그 역할(subagentDescriptor.role·typeName)
 * - messages/*.json: 부모가 보낸 지시(sender = 부모), 자식이 끝났다는 알림(sender = system, "has gone idle")
 * - logs/transcript_full.jsonl: 응답 본문(PLANNER_RESPONSE.content)과 모델
 */

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null
const str = (v: unknown): string => (typeof v === 'string' ? v : '')

const IDLE = "This was the subagent's most recent response: "

interface Conv {
  /** 띄운 쪽 conversationId(세션 자신이면 undefined) */
  parent?: string
  running: boolean
  description: string
  type?: string
  /** 이름 기록(subagents/<id>.json)을 읽었음. 역할이 없으면 이름이 비어 있을 수 있어 이름 유무로 판단하지 않는다 */
  named?: boolean
  /** 이미 처리한 기록 줄 수 */
  lines: number
  /** 마지막으로 읽은 기록 크기(그대로면 다시 읽지 않는다) */
  size?: number
  model?: string
}

function readJson(file: string): Obj | undefined {
  try {
    const v: unknown = JSON.parse(fs.readFileSync(file, 'utf-8'))
    return isObj(v) ? v : undefined
  } catch {
    return undefined // 아직 쓰는 중이면 다음에 다시 읽는다
  }
}

function listJson(dir: string): string[] {
  try {
    return fs.readdirSync(dir).filter((f) => f.endsWith('.json') && f !== 'read.json')
  } catch {
    return []
  }
}

export class AgySubagents {
  private convs = new Map<string, Conv>()
  private seen = new Set<string>()
  private root = ''

  constructor(
    private brain: string | undefined,
    private emit: (ev: AgentEvent) => void
  ) {}

  private dir(conv: string): string {
    return path.join(this.brain!, conv, '.system_generated')
  }

  /** 세션을 연 직후: 이어 여는 세션에 이미 있는 서브·메시지·기록은 지난 것으로 둔다(새로 움직이면 그때 알린다) */
  begin(sessionId: string): void {
    this.root = sessionId
    this.walk(true)
  }

  /** 서브의 도구 호출이 왔다: 그 서브를 작업 중으로 알린다(도구보다 먼저) */
  sawTool(conv: string): void {
    this.scan()
    const known = this.convs.get(conv)
    if (known) return this.start(conv, known)
    // 기록을 읽을 수 없어도 상위의 작업으로 보이지 않게 서브로 만든다
    const c: Conv = { running: false, description: '', lines: 0 }
    this.convs.set(conv, c)
    this.start(conv, c)
  }

  /** 새로 생긴 서브·메시지·기록을 읽어 알린다 */
  scan(): void {
    this.walk(false)
  }

  /** 턴 종료: 남은 기록을 읽고, 끝 알림이 없던 서브를 끝낸다 */
  finish(status: 'completed' | 'stopped'): void {
    this.scan()
    for (const [id, c] of this.convs) this.end(id, c, status)
  }

  private start(id: string, c: Conv): void {
    if (c.running) return
    c.running = true
    this.emit({ kind: 'subagent', phase: 'started', id, toolUseId: id, description: c.description, ...(c.type ? { type: c.type } : {}), ...(c.parent ? { parentId: c.parent } : {}) })
  }

  private end(id: string, c: Conv, status: 'completed' | 'stopped', report?: string): void {
    if (!c.running) return
    c.running = false
    this.emit({ kind: 'subagent', phase: 'ended', id, status, ...(report ? { report } : {}) })
  }

  /** 세션에서 시작해 부모 → 자식 순으로 훑는다. old: 지난 것으로 표시만 한다 */
  private walk(old: boolean): void {
    if (!this.brain || !this.root) return
    const queue = [this.root]
    // 끝 알림은 모아 두었다가 모두 훑은 뒤에 처리한다. 먼저 끝내면 그 뒤에 읽는 자식의 지시·응답이 끝난 서브를 다시 시작시킨다
    const ended = new Map<string, string>() // 서브 id -> 마지막 응답
    for (let i = 0; i < queue.length; i++) {
      const id = queue[i]!
      const conv = this.convs.get(id)
      for (const file of listJson(path.join(this.dir(id), 'subagents'))) {
        const child = file.slice(0, -'.json'.length)
        const known = this.convs.get(child)
        if (!queue.includes(child)) queue.push(child)
        if (known?.named) continue
        const meta = readJson(path.join(this.dir(id), 'subagents', file))
        if (!meta) continue
        const d = isObj(meta.subagentDescriptor) ? meta.subagentDescriptor : {}
        const type = str(d.typeName)
        const c: Conv = known ?? { running: false, description: '', lines: 0 }
        c.parent = id === this.root ? undefined : id
        // self(자기 복제)는 이름이 되지 않는다
        if (type && type !== 'self') c.type = type
        c.description = str(d.role) || c.type || ''
        c.named = true
        this.convs.set(child, c)
        if (old) continue
        if (!known) this.start(child, c)
        // 도구 호출이 먼저 와서 이름 없이 알린 서브: 이제 읽은 이름·상위를 채운다
        else this.emit({ kind: 'subName', sub: child, description: c.description, ...(c.type ? { type: c.type } : {}), ...(c.parent ? { parentId: c.parent } : {}) })
      }
      for (const m of this.newMessages(id)) {
        if (old) continue
        const content = str(m.content)
        const source = isObj(m.sourceMetadata) ? str(m.sourceMetadata.conversationId) : ''
        const at = content.indexOf(IDLE)
        if (m.sender === 'system' && at >= 0 && this.convs.has(source)) ended.set(source, content.slice(at + IDLE.length))
        else if (conv && str(m.sender) === (conv.parent ?? this.root) && content.trim()) {
          this.start(id, conv)
          this.emit({ kind: 'peer', from: '', text: content, sub: id, ...(conv.parent ? { fromTool: conv.parent } : {}) })
        }
      }
      if (conv) this.readLog(id, conv, old)
    }
    // 깊은 쪽(자식)부터 끝낸다
    for (const [id, report] of [...ended].reverse()) this.end(id, this.convs.get(id)!, 'completed', report)
  }

  /** 아직 처리하지 않은 메시지를 보낸 순서로(파일 이름은 순서와 상관없다) */
  private newMessages(conv: string): Obj[] {
    const dir = path.join(this.dir(conv), 'messages')
    const found: Obj[] = []
    for (const file of listJson(dir)) {
      const key = `${conv}/${file}`
      if (this.seen.has(key)) continue
      const m = readJson(path.join(dir, file))
      if (!m) continue
      this.seen.add(key)
      found.push(m)
    }
    return found.sort((a, b) => str(a.timestamp).localeCompare(str(b.timestamp)))
  }

  private readLog(id: string, c: Conv, old: boolean): void {
    const logs = path.join(this.dir(id), 'logs')
    let text: string
    try {
      const full = path.join(logs, 'transcript_full.jsonl')
      const file = fs.existsSync(full) ? full : path.join(logs, 'transcript.jsonl')
      const { size } = fs.statSync(file)
      if (size === c.size) return
      text = fs.readFileSync(file, 'utf-8')
      c.size = size
    } catch {
      return
    }
    const lines = text.split('\n').slice(0, -1) // 마지막 조각은 아직 쓰는 중일 수 있다
    for (const line of lines.slice(c.lines)) {
      if (old) break
      let step: unknown
      try {
        step = JSON.parse(line)
      } catch {
        continue
      }
      if (!isObj(step) || step.type !== 'PLANNER_RESPONSE') continue
      this.start(id, c)
      const model = str(step.model)
      if (model && model !== c.model) {
        c.model = model
        const split = splitAgyModel(model)
        this.emit({ kind: 'subModel', sub: id, model: split.model, ...(split.effort ? { effort: split.effort } : {}) })
      }
      const body = str(step.content)
      if (body.trim()) this.emit({ kind: 'text', text: body, sub: id })
    }
    c.lines = lines.length
  }
}
