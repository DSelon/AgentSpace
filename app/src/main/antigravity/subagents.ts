import * as fs from 'node:fs'
import * as path from 'node:path'
import { AGY_NOT_RUN, agyToolOf } from '../../core/acpMessages'
import { callsAgentCli, shellCommandOf } from '../../core/agentCli'
import { splitAgyModel } from '../../core/antigravityModels'
import type { AgentEvent } from '../../core/sdkMessages'
import { sendCard } from '../../core/sendCard'

/**
 * Antigravity 서브에이전트 따라가기. ACP로는 서브의 도구 호출(toolCallId = `<서브 conversationId>:<호출 id>`)만 오므로, 이름·중첩·지시·
 * 응답·모델·종료는 agy가 계정 폴더에 남기는 기록(brain/<conversationId>/.system_generated)에서 읽는다(agy 1.6.2로 확인).
 * - subagents/<자식 id>.json: 자식과 그 역할(subagentDescriptor.role·typeName)
 * - messages/*.json: 받은 메시지(sender = 보낸 conversationId, 타이머는 '<id>/task-N'), 자식이 끝났다는 알림(sender = system, "has gone idle")
 * - logs/transcript_full.jsonl: 응답 본문(PLANNER_RESPONSE.content)·모델·도구 호출(tool_calls)과 그 결과(GENERIC)
 *   ACP는 승인이 필요한 서브의 호출만 보내므로(agy 1.6.4) 나머지 서브 도구는 여기서 읽는다
 */

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null
const str = (v: unknown): string => (typeof v === 'string' ? v : '')

const IDLE = "This was the subagent's most recent response: "
/** agy가 백그라운드 작업을 모두 멈췄다는 알림(sender = system) */
const TASKS_STOPPED = /^\[Notice\] All your (?:subagents and )?background tasks have been stopped/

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
  /** 결과를 기다리는 기록의 도구 호출(순서대로). null: ACP가 이미 보인 호출 */
  calls?: ({ id: string; cli: boolean } | null)[]
  /** 마지막으로 메시지를 받은 시각 */
  messagedAt?: string
}

/** 백그라운드 작업의 끝. canceled면 result는 취소 안내문이다 */
interface TaskEnd {
  canceled: boolean
  result: string
}

/** 대화 순서로 합쳐 처리할 일 */
interface Step {
  at: string
  run(): void
}

/** 도구 호출을 비교하는 값(agy가 덧붙인 설명 인자와 키 순서는 뺀다) */
function callKey(conv: string, name: string, args: unknown): string {
  const o = isObj(args) ? args : {}
  return JSON.stringify([conv, name, Object.keys(o).filter((k) => k !== 'toolSummary' && k !== 'toolAction').sort().map((k) => [k, o[k]])])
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

/** 센 것을 하나 쓰면 true */
function take(counts: Map<string, number>, key: string): boolean {
  const n = counts.get(key)
  if (!n) return false
  counts.set(key, n - 1)
  return true
}

export class AgySubagents {
  private convs = new Map<string, Conv>()
  private seen = new Set<string>()
  private root = ''
  /** 한쪽(ACP·기록)만 본 서브 도구 호출의 수. 다른 쪽에 오면 같은 호출로 보고 한 번만 보인다 */
  private fromAcp = new Map<string, number>()
  private fromLog = new Map<string, number>()
  /** 'a>b' -> a가 b에게 보낸 글 중 끝 알림의 보고와 아직 짝짓지 않은 것(본문이 같으면 한 번만 보인다) */
  private sent = new Map<string, string[]>()
  /** 백그라운드로 넘어간 CLI 호출(작업 id '<conv>/task-N' -> 호출 id)과, 그 호출보다 먼저 읽은 작업 결과 */
  private tasks = new Map<string, string>()
  private taskResults = new Map<string, TaskEnd>()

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

  private end(id: string, c: Conv, status: 'completed' | 'stopped'): void {
    if (!c.running) return
    c.running = false
    this.emit({ kind: 'subagent', phase: 'ended', id, status })
  }

  /** 세션에서 시작해 부모 → 자식 순으로 서브를 찾은 뒤, 각 대화의 메시지와 기록을 시간 순으로 처리한다. old: 지난 것으로 표시만 한다 */
  private walk(old: boolean): void {
    if (!this.brain || !this.root) return
    const queue = [this.root]
    for (let i = 0; i < queue.length; i++) {
      const id = queue[i]!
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
    }
    // 끝 알림은 모아 두었다가 모두 읽은 뒤에 처리한다. 먼저 끝내면 그 뒤에 읽는 자식의 지시·응답이 끝난 서브를 다시 시작시킨다
    const idle: { child: string; to: string; report: string; at: string }[] = []
    for (const id of queue) {
      const steps: Step[] = []
      for (const m of this.newMessages(id)) {
        if (old) continue
        const content = str(m.content)
        const source = isObj(m.sourceMetadata) ? str(m.sourceMetadata.conversationId) : ''
        const at = content.indexOf(IDLE)
        if (m.sender === 'system' && at >= 0 && this.convs.has(source)) idle.push({ child: source, to: id, report: content.slice(at + IDLE.length), at: str(m.timestamp) })
        else steps.push({ at: str(m.timestamp), run: () => this.message(id, m) })
      }
      const conv = this.convs.get(id)
      if (conv) steps.push(...this.readLog(id, conv, old))
      // 기록의 시각은 초 단위다: 같은 초에는 받은 메시지를 먼저 둔다(정렬은 순서를 지킨다)
      for (const s of steps.sort((a, b) => a.at.slice(0, 19).localeCompare(b.at.slice(0, 19)))) s.run()
    }
    // 깊은 쪽(자식)부터 보고하고 끝낸다. 끝 알림 뒤에 메시지를 받은 서브는 다시 일하는 중이다
    for (const e of idle.sort((a, b) => a.at.localeCompare(b.at)).sort((a, b) => queue.indexOf(b.child) - queue.indexOf(a.child))) {
      const body = e.report.trim()
      const twin = this.sent.get(`${e.child}>${e.to}`)
      const at = twin?.indexOf(body) ?? -1
      if (at >= 0) twin!.splice(at, 1) // 같은 글을 이미 send_message로 보였다
      else if (body) {
        this.peer(e.child, e.to, body)
        const to = this.convs.get(e.to)
        // 자동 보고에는 보낸 쪽의 전송 호출이 없다
        this.emit({ kind: 'tool', ...sendCard('antigravity', e.to, body, to?.type || to?.description || '메인'), id: `${e.child}#send@${e.at}`, sub: e.child, passive: true })
      }
      const c = this.convs.get(e.child)!
      if ((c.messagedAt ?? '') <= e.at) this.end(e.child, c, 'completed')
    }
  }

  /** 다른 에이전트가 보낸 메시지 하나를 받는 쪽 대화에 보인다 */
  private message(to: string, m: Obj): void {
    const sender = str(m.sender)
    const body = str(m.content).trim()
    if (sender.startsWith(`${to}/task-`)) return this.taskDone(sender, body)
    if (sender === 'system' && TASKS_STOPPED.test(body)) return this.tasksStopped(to)
    if (sender === to || (sender !== this.root && !this.convs.has(sender)) || !body) return
    const conv = this.convs.get(to)
    if (conv) {
      conv.messagedAt = str(m.timestamp)
      this.start(to, conv)
    }
    const key = `${sender}>${to}`
    this.sent.set(key, [...(this.sent.get(key) ?? []), body].slice(-20))
    this.peer(sender, to, body)
  }

  private peer(from: string, to: string, body: string): void {
    if (!body) return
    const sub = to === this.root ? undefined : to
    const sender = this.convs.get(from)
    this.emit({ kind: 'peer', from: sender ? sender.type || sender.description : '', text: body, unique: true, ...(sub ? { sub } : {}), ...(from !== this.root ? { fromTool: from } : {}) })
  }

  /** ACP로 온 서브 도구 호출. 기록에서 이미 보였으면 true */
  acpTool(conv: string, name: string, args: unknown): boolean {
    const key = callKey(conv, name, args)
    if (take(this.fromLog, key)) return true
    this.fromAcp.set(key, (this.fromAcp.get(key) ?? 0) + 1)
    return false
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

  /** 기록에 새로 쌓인 줄을 처리할 일로 */
  private readLog(id: string, c: Conv, old: boolean): Step[] {
    const logs = path.join(this.dir(id), 'logs')
    let text: string
    try {
      const full = path.join(logs, 'transcript_full.jsonl')
      const file = fs.existsSync(full) ? full : path.join(logs, 'transcript.jsonl')
      const { size } = fs.statSync(file)
      if (size === c.size) return []
      text = fs.readFileSync(file, 'utf-8')
      c.size = size
    } catch {
      return []
    }
    const lines = text.split('\n').slice(0, -1) // 마지막 조각은 아직 쓰는 중일 수 있다
    const steps: Step[] = []
    for (const line of lines.slice(c.lines)) {
      if (old) break
      let step: unknown
      try {
        step = JSON.parse(line)
      } catch {
        continue
      }
      if (!isObj(step)) continue
      const s = step
      if (s.type === 'PLANNER_RESPONSE') steps.push({ at: str(s.created_at) || '9', run: () => this.response(id, c, s) })
      else if (s.type === 'GENERIC' && s.source === 'MODEL') steps.push({ at: str(s.created_at) || '9', run: () => this.result(c, s) })
    }
    c.lines = lines.length
    return steps
  }

  private response(id: string, c: Conv, step: Obj): void {
    this.start(id, c)
    const model = str(step.model)
    if (model && model !== c.model) {
      c.model = model
      const split = splitAgyModel(model)
      this.emit({ kind: 'subModel', sub: id, model: split.model, ...(split.effort ? { effort: split.effort } : {}) })
    }
    const body = str(step.content)
    if (body.trim()) this.emit({ kind: 'text', text: body, sub: id })
    const calls = Array.isArray(step.tool_calls) ? step.tool_calls.filter(isObj) : []
    calls.forEach((call, i) => {
      const name = str(call.name)
      const args = isObj(call.args) ? call.args : {}
      const key = callKey(id, name, args)
      if (take(this.fromAcp, key)) return void (c.calls ??= []).push(null)
      this.fromLog.set(key, (this.fromLog.get(key) ?? 0) + 1)
      const t = agyToolOf(name, args)
      const toolId = `${id}#${String(step.step_index)}.${i}`
      const command = shellCommandOf(t.name, t.input)
      ;(c.calls ??= []).push({ id: toolId, cli: !!command && callsAgentCli(command) })
      this.emit({ kind: 'tool', name: t.name, summary: t.summary, input: t.input, id: toolId, sub: id, passive: true })
    })
  }

  private result(c: Conv, step: Obj): void {
    const call = c.calls?.shift()
    if (!call) return
    const content = str(step.content)
    // ERROR(권한 거절 등)·INVALID(잘못된 호출)는 실행되지 않았다: 안내문은 명령의 출력이 아니다
    if (step.status === 'ERROR' || step.status === 'INVALID') {
      const body = content.replace(/^(Created At|Completed At): [^\n]*\n/gm, '').replace(/^Encountered error in step execution: /, '')
      return void this.emit({ kind: 'toolResult', id: call.id, ok: false, ...(step.status === 'INVALID' || AGY_NOT_RUN.test(body) ? { notRun: true } : {}) })
    }
    // RUNNING: 백그라운드로 넘겼다는 안내다. CLI 호출은 작업 결과 메시지가 올 때까지 끝내지 않는다
    const task = call.cli && step.status === 'RUNNING' ? /task id: (\S+)/.exec(content)?.[1] : undefined
    if (task) {
      const end = this.taskResults.get(task)
      if (end === undefined) this.tasks.set(task, call.id)
      else this.settle(task, call.id, end)
      return
    }
    const ok = (typeof step.exit_code !== 'number' || step.exit_code === 0) && !content.startsWith('Encountered error')
    // 'Created At: …\nCompleted At: …\n본문'
    if (call.cli) this.emit({ kind: 'shellOutput', id: call.id, text: content.replace(/^(Created At|Completed At): [^\n]*\n/gm, '') })
    this.emit({ kind: 'toolResult', id: call.id, ok })
  }

  /** 작업('<conv>/task-N')이 보낸 메시지. 결과가 아닌 것(타이머 알림 등)은 버린다 */
  private taskDone(task: string, body: string): void {
    const found = /^Task id "[^"]*" (finished|was canceled) with result:\r?\n([\s\S]*?)(\r?\nLog: file:\S*)?$/.exec(body)
    if (!found) return
    this.taskEnded(task, { canceled: found[1] === 'was canceled', result: found[2]! })
  }

  /** 대화 to의 작업(to가 세션 자신이면 모든 작업)을 멈춤으로 끝낸다 */
  private tasksStopped(to: string): void {
    for (const task of [...this.tasks.keys()]) if (to === this.root || task.startsWith(`${to}/`)) this.taskEnded(task, { canceled: true, result: '' })
  }

  private taskEnded(task: string, end: TaskEnd): void {
    const call = this.tasks.get(task)
    if (call === undefined) return void this.taskResults.set(task, end)
    this.tasks.delete(task)
    this.settle(task, call, end)
  }

  private settle(task: string, id: string, { canceled, result }: TaskEnd): void {
    if (canceled) {
      // 취소는 '중지'다: 백그라운드 작업의 끝 알림(Claude의 killed와 같은 경로)으로 알리고 안내문은 응답으로 보이지 않는다
      this.emit({ kind: 'shellOutput', id, text: '', background: task })
      this.emit({ kind: 'shellDone', taskId: task, status: 'stopped', outputFile: '' })
      this.emit({ kind: 'toolResult', id })
      return
    }
    this.emit({ kind: 'shellOutput', id, text: result })
    this.emit({ kind: 'toolResult', id, ok: /Command exited with code 0\./.test(result) })
  }
}
