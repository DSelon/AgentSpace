import * as fs from 'node:fs'
import { accountLabel } from '../../core/accountLabel'
import { detectAgentClis, shellCommandOf } from '../../core/agentCli'
import { normalizeResetsAtMs } from '../../core/limits'
import { runErrorText, SUBSCRIPTION_ERROR } from '../../core/runError'
import { compactInput } from '../../core/toolDetail'
import type { AgentEvent } from '../../core/agentEvent'
import { savedImagePath } from '../imageGeneration'
import type { CliReport } from '../subagents/report'
import type { SubagentTracker } from '../subagentTracker'
import type { AwaitingTracker } from '../toolHooks'
import type { AgentState, Notify } from './state'
import type { Located, ProviderAdapter, Session } from './types'

/** 백그라운드 작업 출력 파일의 끝 max바이트만 읽는다(없으면 빈 문자열) */
function readTail(file: string, max = 2_000_000): string {
  try {
    const fd = fs.openSync(file, 'r')
    try {
      const size = fs.fstatSync(fd).size
      const buf = Buffer.alloc(Math.min(size, max))
      return buf.subarray(0, fs.readSync(fd, buf, 0, buf.length, size - buf.length)).toString('utf-8')
    } finally {
      fs.closeSync(fd)
    }
  } catch {
    return ''
  }
}

export interface StreamDeps {
  state: AgentState
  notify: Notify
  subs: SubagentTracker
  /** 메인 출력이 옴: 보낸 메시지가 없으면 CLI가 스스로 연 턴으로 본다 */
  selfTurn(id: string, s: Session): void
  /** failure: 이 턴이 실패했으면 그 사유 */
  endTurn(loc: Located, s: Session, failure?: string): void
  /** 살아 있는 백그라운드 서브에이전트 전체(교체) */
  setBackground(id: string, s: Session, subIds: string[]): void
  /** 이미지 생성 카드의 파일 경로 */
  onImage(file: string): void
}

/** 세션 하나의 출력 이벤트를 대화·서브에이전트·사용량·컨텍스트에 반영한다. 세션마다 새로 만든다 */
export class StreamHandler {
  /** 이 세션이 한도에 도달했으면 존재(초기화 시각은 모를 수 있다). 읽는 쪽은 이것이 생기면 멈춘다 */
  limit: { resetsAt?: number } | undefined
  private lastRejectedResetsAt: number | undefined
  /** 이 턴에 합성 메시지로 온 실행 오류. 결과 줄(없으면 출력이 끝날 때)에서 한 번만 알린다 */
  private error: { code: string; text: string } | undefined
  /** 이 턴에 모델이 실제로 응답했다(모델을 부르지 않는 명령의 성공은 구독을 확인해 주지 않는다) */
  private answered = false

  constructor(
    private d: StreamDeps,
    private adapter: ProviderAdapter,
    private loc: Located,
    private s: Session,
    private awaiting: AwaitingTracker
  ) {}

  /** 이벤트 하나를 처리한다. 기다려야 하는 것(턴 종료)만 Promise를 돌려준다 */
  handle(ev: AgentEvent): Promise<void> | undefined {
    const { adapter, loc, s } = this
    const { agent } = loc
    const { state, subs, notify } = this.d
    switch (ev.kind) {
      case 'init':
        state.setSession(agent, ev.sessionId)
        adapter.modelReported(agent, ev.model, ev.effort)
        break
      case 'modelConfig':
        adapter.modelReported(agent, ev.model, ev.effort)
        break
      case 'title':
        state.setName(agent, ev.title)
        break
      case 'delta': {
        const target = this.outputTarget(ev.sub)
        if (target) notify.push({ type: 'delta', agentId: target, text: ev.text })
        break
      }
      case 'outTokens': {
        const target = this.outputTarget(ev.sub)
        if (target) notify.push({ type: 'tokens', agentId: target, tokens: ev.tokens, start: ev.start })
        break
      }
      case 'text':
        if (!ev.sub) this.d.selfTurn(agent.id, s)
        if (!ev.sub) state.item(loc, 'assistant', ev.text)
        else subs.subItem(ev.sub, 'assistant', ev.text)
        break
      case 'tool':
        this.onTool(ev)
        break
      case 'toolUpdate':
        if (ev.sub) subs.updateSubCard(ev.sub, ev.id, ev.summary, ev.name, ev.input)
        else state.updateTool(loc, ev.id, ev.summary, ev.name, compactInput(ev.input))
        break
      case 'peer':
        this.onPeer(ev)
        break
      case 'toolResult':
        this.awaiting.remove(ev.id)
        adapter.toolEnded?.(ev.id, ev.ok !== false)
        if (ev.ok === false) subs.onToolFailed(ev.id)
        if (ev.notRun) subs.cliNotRun(ev.id)
        subs.cliResult(ev.id, s.interrupted ? 'stopped' : ev.ok === false ? 'failed' : 'completed')
        break
      case 'shellOutput':
        for (const r of subs.cliOutput(ev.id, ev.text, ev.background)) this.showReport(r)
        break
      case 'shellDone':
        if (subs.isCliTask(ev.taskId)) for (const r of subs.shellDone(ev.taskId, ev.status, readTail(ev.outputFile))) this.showReport(r)
        break
      case 'usageInfo':
        adapter.accounts?.setUsage(s.account.id, ev.usage)
        notify.snapshot()
        break
      case 'limitReached':
        this.limit ??= { resetsAt: ev.resetsAt }
        break
      case 'context': {
        const max = ev.max ?? agent.contextMax
        if (max) state.setContext(agent, Math.min(100, (ev.tokens / max) * 100), max)
        break
      }
      case 'subLink':
        subs.linkAgent(agent.id, ev.sub, ev.agentId)
        break
      case 'subModel':
        if (ev.model) subs.setSubagent(agent.id, subs.subIdOf(ev.sub), (x) => (x.model === ev.model ? false : ((x.model = ev.model), true)))
        if (ev.effort) subs.setSubagent(agent.id, subs.subIdOf(ev.sub), (x) => (x.effort === ev.effort ? false : ((x.effort = ev.effort), true)))
        break
      case 'subName':
        // subIdOf는 새 턴이 지운 서브를 작업 중으로 되살리므로 쓰지 않는다. 이 이벤트를 내는 Codex·agy는 호출 키가 곧 서브 id다
        subs.nameSubagent(agent.id, ev.sub, ev)
        break
      case 'subagent':
        this.showReport(subs.onSubagent(agent.id, ev, agent.name))
        break
      case 'backgroundAgents':
        this.d.setBackground(agent.id, s, ev.ids)
        break
      case 'rateLimit':
        adapter.accounts?.updateUsage(s.account.id, ev.info, Date.now())
        if (ev.info.status === 'rejected') {
          this.lastRejectedResetsAt = ev.info.resetsAt === undefined ? undefined : normalizeResetsAtMs(ev.info.resetsAt)
          this.limit ??= { resetsAt: this.lastRejectedResetsAt }
        }
        notify.snapshot()
        break
      case 'assistantError':
        if (ev.error === 'rate_limit') {
          this.limit ??= { resetsAt: this.lastRejectedResetsAt }
          break
        }
        if (ev.error === SUBSCRIPTION_ERROR) {
          adapter.accounts?.setBlocked(s.account.id, Date.now())
          notify.snapshot()
        }
        if (ev.text === undefined) state.item(loc, 'system', `오류(${ev.error})`)
        else this.error = { code: ev.error, text: ev.text }
        break
      case 'usage':
        this.answered = true
        // 실행 중 근사: 마지막으로 아는 윈도우 크기로 나눈다(모르면 이전 값 유지)
        if (agent.contextMax) state.setContext(agent, Math.min(100, (ev.tokens / agent.contextMax) * 100), agent.contextMax)
        break
      case 'result':
        return this.onResult(ev)
    }
    return undefined
  }

  /** 아직 알리지 않은 실행 오류가 있으면 대화에 남기고 그 글을 돌려준다(결과 없이 출력이 끝났을 때) */
  flushError(): string | undefined {
    const error = this.error
    if (!error) return undefined
    this.error = undefined
    const text = this.errorText(error)
    this.d.state.item(this.loc, 'system', `실행 실패: ${text}`)
    return text
  }

  private errorText(error: { code: string; text: string }, result?: string): string {
    return runErrorText(error.code, result || error.text, accountLabel(this.s.account))
  }

  /** 전송 명령 없이 메인이 받는 서브의 보고를 메인 대화에 */
  private showReport(r: CliReport | undefined): void {
    if (r) this.d.state.item(this.loc, 'peer', r.text, { from: r.from, fromProvider: r.fromProvider })
  }

  /** 스트리밍 출력이 보일 대화(에이전트 또는 서브에이전트) id */
  private outputTarget(sub: string | undefined): string | undefined {
    if (sub) return this.d.subs.subIdOf(sub)
    this.d.selfTurn(this.loc.agent.id, this.s)
    return this.loc.agent.id
  }

  private onTool(ev: Extract<AgentEvent, { kind: 'tool' }>): void {
    const { agent } = this.loc
    const { state, subs } = this.d
    if (ev.silent) return void this.adapter.toolStarted?.(this.loc, ev)
    if (!ev.sub && !ev.passive) this.d.selfTurn(agent.id, this.s)
    const saved = savedImagePath({ tool: ev.name, input: ev.input })
    if (saved) this.d.onImage(saved)
    // 전송 도구의 본문은 서브 대화에서만 전문을 둔다(메인 대화는 저장한다)
    if (!ev.sub) state.item(this.loc, 'tool', ev.summary, { tool: ev.name, input: compactInput(ev.input), ...(ev.passive ? { callId: ev.id } : {}) })
    else if (ev.passive && ev.id) subs.subCard(ev.sub, ev.id, ev.summary, ev.name, ev.input)
    else subs.subItem(ev.sub, 'tool', ev.summary, { tool: ev.name, input: ev.input })
    if (ev.name === 'Agent' && ev.id) subs.onAgentCall(agent, ev.id, ev.sub, ev.input)
    if (ev.name === 'SendMessage' && ev.id) subs.onSendMessage(agent, ev.id, ev.sub, ev.input)
    this.onShell(ev)
    if (!ev.passive) this.adapter.toolStarted?.(this.loc, ev)
  }

  /** 셸 명령이 다른 AI CLI의 비대화 실행이면 서브로 등록한다 */
  private onShell(ev: Extract<AgentEvent, { kind: 'tool' }>): void {
    const command = shellCommandOf(ev.name, ev.input)
    if (!ev.id || !command) return
    this.d.subs.onCliCall(this.loc.agent, ev.id, ev.sub, detectAgentClis(command, ev.name === 'PowerShell' ? 'powershell' : this.adapter.shell), command)
  }

  private onPeer(ev: Extract<AgentEvent, { kind: 'peer' }>): void {
    const { agent } = this.loc
    const { state, subs } = this.d
    if (!ev.sub) {
      state.item(this.loc, 'peer', ev.text, { from: ev.fromTool ? subs.subagentLabel(agent.id, ev.fromTool, ev.from) : ev.from, fromProvider: this.adapter.provider })
      return
    }
    if (subs.isEcho(ev.sub, ev.text) || (!ev.unique && ev.fromTool && subs.endsWithPeer(ev.sub, ev.text))) return // 이미 보이는 메시지의 사본
    subs.subItem(ev.sub, 'peer', ev.text, { from: ev.fromTool ? subs.subagentLabel(agent.id, ev.fromTool, ev.from) : ev.from || agent.name })
  }

  private async onResult(ev: Extract<AgentEvent, { kind: 'result' }>): Promise<void> {
    const { adapter, loc, s } = this
    const { state } = this.d
    if (ev.sessionId) state.setSession(loc.agent, ev.sessionId)
    const { error, answered } = this
    this.error = undefined
    this.answered = false
    // 합성 오류가 있었으면 결과가 성공이어도 실패한 턴이다
    const ok = ev.ok && !error
    if (ok && answered) {
      adapter.accounts?.setBlocked(s.account.id, undefined)
      this.d.notify.snapshot()
    }
    if (adapter.afterTurn) {
      // 한도 오류가 문구로 알려지지 않은 실패도 사용량 조회로 한도인지 가린다(한도면 실패 안내를 남기지 않는다)
      const failed = !ok && !this.limit && !s.interrupted
      const checked = adapter.afterTurn(s.account.id, failed)
      // 성공한 턴은 조회(최대 30초)를 기다리지 않는다. 실패한 턴만 한도 판정을 기다린다
      const resetsAt = failed ? await checked : undefined
      if (resetsAt !== undefined) this.limit = { resetsAt }
    }
    const failure = ok ? undefined : error ? this.errorText(error, ev.text) : ev.text || '알 수 없는 오류'
    if (failure && (error || (!this.limit && !s.interrupted))) state.item(loc, 'system', `실행 실패: ${failure}`)
    try {
      // 프로세스가 살아 있는 지금 조회한다. 실패하면 근사값을 그대로 둔다.
      const u = await s.q.getContextUsage({ detail: 'summary' })
      if (typeof u.percentage === 'number') state.setContext(loc.agent, u.percentage, u.maxTokens)
    } catch {
      /* 무시 */
    }
    if (!this.limit && !s.closing) this.d.endTurn(loc, s, failure)
  }
}
