import { cliOutputText, type AgentCliCall } from '../../core/agentCli'
import { cliOutcomes, type CliOutcome } from '../../core/cliRuns'
import { PROVIDER_LABEL } from '../../shared/providers'
import type { CliFiles } from '../cliFiles'
import type { SubChats } from './chat'
import { reportToCaller, type CliReport } from './report'
import type { SubEndStatus, SubNotify, SubRoster } from './roster'

/** 셸 도구가 부른 CLI 하나. parentId: 부른 쪽이 서브면 그 id */
interface CliRun {
  agentId: string
  subId: string
  parentId?: string
  call: AgentCliCall
  /** 서브 대화에 처음 넣은 지시 */
  instruction: string
  /** 부른 쪽 이름(서브 이름 또는 에이전트 이름) */
  caller: string
  /** 백그라운드로 넘긴 작업(끝날 때까지 작업 중) */
  taskId?: string
}

/** 셸 도구의 CLI(agy -p, codex exec, claude -p)로 부른 다른 AI를 서브로 보이고, 셸 출력을 서브 대화와 보고로 나눈다 */
export class CliSubs {
  /** 도구 호출 id -> 그 명령의 호출별 서브 */
  private clis = new Map<string, CliRun[]>()

  constructor(
    private notify: SubNotify,
    private files: CliFiles,
    private roster: SubRoster,
    private chats: SubChats
  ) {}

  /** 셸 도구가 다른 AI CLI를 비대화로 실행함: 호출마다 호출한 쪽 아래의 서브로 만들고 지시를 보인다(모르면 명령) */
  onCall(toolUseId: string, by: { agentId: string; parentId?: string; caller: string }, calls: AgentCliCall[], command: string): void {
    if (this.clis.has(toolUseId) || calls.length === 0) return
    this.clis.set(toolUseId, [])
    for (const call of calls) this.add(toolUseId, { ...by, call, instruction: call.prompt ?? `지시를 알 수 없어 명령을 표시합니다.\n${command}` })
    this.notify.snapshot()
  }

  /** 호출(또는 그 호출의 실행) 하나의 서브를 만든다 */
  private add(toolUseId: string, run: Omit<CliRun, 'subId' | 'taskId'>, taskId?: string): CliRun {
    const runs = this.clis.get(toolUseId)!
    const list = this.roster.list(run.agentId)
    let n = runs.length + 1
    let subId = runs.length === 0 ? `cli-${toolUseId}` : `cli-${toolUseId}-${n}`
    while (list.some((s) => s.id === subId)) subId = `cli-${toolUseId}-${++n}`
    const { call, parentId } = run
    this.roster.add(run.agentId, { id: subId, type: call.agent ?? PROVIDER_LABEL[call.provider], description: run.instruction.slice(0, 80), status: 'running', provider: call.provider, ...(parentId ? { parentId } : {}), ...(call.model ? { model: call.model } : {}) })
    this.chats.setSender(subId, this.roster.senderAi(run.agentId, parentId)) // 말풍선의 보낸 쪽 아이콘은 호출자
    this.chats.add(subId, 'peer', run.instruction, { from: run.caller })
    const made: CliRun = { ...run, subId, ...(taskId ? { taskId } : {}) }
    runs.push(made)
    return made
  }

  /** CLI를 부른 셸 도구의 출력. 백그라운드로 넘긴 것이면 작업 id만 기억한다 */
  output(toolUseId: string, text: string, background?: string): CliReport[] {
    const runs = this.clis.get(toolUseId)
    if (!runs) return []
    if (background) for (const c of runs) c.taskId = background
    else if (!runs[0]!.taskId) return this.showOutput(toolUseId, cliOutputText(text)) // taskId가 있으면 백그라운드로 넘겼다는 안내문이다
    return []
  }

  /**
   * 끝난 명령의 출력을 호출별 서브 대화에 도구·답변으로 넣고 최종 답변을 호출한 쪽에 보고한다.
   * 평문 호출이면 글 그대로 답변이다. 이벤트 출력을 요청했는데 뽑은 것이 없으면 원문을 서브 대화에만 보인다.
   * AI 세션이 시작되지 않은 호출의 서브는 지운다.
   */
  private showOutput(toolUseId: string, text: string): CliReport[] {
    const runs = this.clis.get(toolUseId)
    if (!runs) return []
    const source = runs.some((r) => r.call.events) ? (this.files.savedOutput(text) ?? text) : text
    const outcomes = cliOutcomes(runs.map((r) => r.call), source, (id) => this.files.agyLog(id))
    const reports: CliReport[] = []
    // 반복·재시도로 여러 번 돈 호출은 실행마다 서브를 나눈다. runs는 지우면 바뀌므로 사본으로 돈다
    ;[...runs].forEach((c, i) => {
      const o = outcomes[i]!
      if (o.failed) return this.remove(toolUseId, c)
      // 명령에서 알 수 없던 지시를 기록에서 알게 됨
      if (o.prompt !== undefined && c.call.prompt === undefined) this.chats.setInstruction(c.subId, o.prompt)
      const results: [CliRun, CliOutcome][] = [[c, o]]
      for (const session of o.more ?? []) {
        const extra = this.add(toolUseId, { ...c, instruction: session.prompt ?? c.instruction }, c.taskId)
        results.push([extra, { entries: session.entries }])
      }
      for (const [run, result] of results) {
        const report = this.showOutcome(run, result)
        const toMain = report ? reportToCaller(this.roster, this.chats, { ...run, provider: run.call.provider }, report) : undefined
        if (toMain) reports.push(toMain)
      }
    })
    if (outcomes.some((o) => o.more)) this.notify.snapshot()
    return reports
  }

  /** 호출 하나의 결과를 서브 대화에 넣고 보고할 답변을 돌려준다 */
  private showOutcome(c: CliRun, o: CliOutcome): string | undefined {
    let report: string | undefined
    for (const e of o.entries ?? []) {
      if (e.kind === 'tool') this.chats.add(c.subId, 'tool', e.summary, { tool: e.name, input: e.input })
      else this.chats.add(c.subId, 'assistant', (report = e.text))
    }
    if (o.raw) {
      // 백그라운드 출력은 크게 읽으므로 평문은 끝부분만 보인다
      const raw = o.raw.slice(-20000)
      this.chats.add(c.subId, 'assistant', raw)
      if (o.answer) report = raw
    }
    return report
  }

  /** 시작되지 않은 호출: 서브와 그 대화를 지운다(호출한 쪽의 도구 말풍선만 남는다) */
  private remove(toolUseId: string, c: CliRun): void {
    this.roster.replace(c.agentId, this.roster.list(c.agentId).filter((s) => s.id !== c.subId))
    this.chats.forget(c.subId)
    this.keep(toolUseId, (this.clis.get(toolUseId) ?? []).filter((r) => r.subId !== c.subId))
    this.notify.snapshot()
  }

  private keep(toolUseId: string, runs: CliRun[]): void {
    if (runs.length > 0) this.clis.set(toolUseId, runs)
    else this.clis.delete(toolUseId)
  }

  /** 지워진 서브들의 호출을 잊는다 */
  forget(subIds: ReadonlySet<string>): void {
    for (const [tool, runs] of this.clis) if (runs.some((c) => subIds.has(c.subId))) this.keep(tool, runs.filter((c) => !subIds.has(c.subId)))
  }

  /** 도구가 거절 등으로 실행되지 않음 */
  notRun(toolUseId: string): void {
    for (const c of this.clis.get(toolUseId) ?? []) this.remove(toolUseId, c)
  }

  /** CLI를 부른 셸 도구가 끝남. 백그라운드 실행은 도구가 곧바로 돌아오므로 작업이 끝날 때까지 둔다 */
  result(toolUseId: string, status: SubEndStatus): void {
    for (const c of this.clis.get(toolUseId) ?? []) {
      if (!c.taskId || status !== 'completed') this.roster.setStatus(c.agentId, c.subId, status)
    }
  }

  /** 그 백그라운드 작업이 CLI 서브의 것인지(출력 파일은 이때만 읽는다) */
  isTask(taskId: string): boolean {
    return [...this.clis.values()].some((runs) => runs[0]!.taskId === taskId)
  }

  /** 백그라운드 작업의 종료 알림이 작업 id로 옴: 그 서브의 상태를 맞춘다 */
  taskEnded(taskId: string, status: SubEndStatus): void {
    for (const c of [...this.clis.values()].flat()) if (c.taskId === taskId) this.roster.setStatus(c.agentId, c.subId, status)
  }

  /** 백그라운드 셸 작업의 끝과 출력 */
  shellDone(taskId: string, status: SubEndStatus, output: string): CliReport[] {
    const reports: CliReport[] = []
    for (const [toolUseId, runs] of this.clis) {
      if (runs[0]!.taskId !== taskId) continue
      reports.push(...this.showOutput(toolUseId, cliOutputText(output)))
      for (const c of this.clis.get(toolUseId) ?? []) this.roster.setStatus(c.agentId, c.subId, status)
    }
    return reports
  }
}
