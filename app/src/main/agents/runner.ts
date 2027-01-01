import fs from 'node:fs'
import { isLimited } from '../../core/limits'
import type { AccountService } from '../accountService'
import type { ApprovalQueue } from '../approvals'
import type { FileService } from '../fileService'
import { killTree, killTreeSync } from '../processTree'
import type { QuestionQueue } from '../questions'
import type { AgentRecord } from '../store'
import type { SubagentTracker } from '../subagentTracker'
import { AwaitingTracker } from '../toolHooks'
import { LimitHandler } from './limits'
import type { AgentState, Notify } from './state'
import { StreamHandler, type StreamDeps } from './stream'
import type { Located, Outgoing, ProviderAdapter, Session } from './types'

const INTERRUPT_GRACE_MS = 8000

interface RunnerDeps {
  state: AgentState
  notify: Notify
  files: FileService
  subs: SubagentTracker
  approvals: ApprovalQueue
  questions: QuestionQueue
  adapterOf(agent: AgentRecord): ProviderAdapter
  /** 계정 서비스 전부(제공자마다 하나) */
  services: AccountService[]
  /** 다른 에이전트가 보낸 메시지로 턴을 시작함(답장 대상 기억용) */
  noteSender(agentId: string, from: { id: string; name: string }): void
  /** 이미지 생성 카드의 파일 경로 */
  onImage(file: string): void
  /** 이 에이전트의 세션이 중단되거나 끝난다: 그 에이전트가 도구로 부른 실행을 멈춘다 */
  onStopped(agentId: string): void
}

/** 연결을 닫는다(입력 종료 → 출력 스트림 종료) */
export function endConnection(s: Session): void {
  s.closing = true
  s.input?.end()
  try {
    s.q.close()
  } catch {
    /* 무시 */
  }
}

/** 연결을 닫고 프로세스를 트리째 정리한다 */
export function disconnect(s: Session): void {
  endConnection(s)
  const child = s.proc.child
  if (s.proc.pid) killTree(s.proc.pid) // Codex·Antigravity: 대화 기록은 항목마다 디스크에 남으므로 곧바로 트리째 정리한다
  else if (child?.pid) setTimeout(() => child.exitCode === null && killTree(child.pid), 3000).unref()
}

/** 에이전트마다 상시 프로세스(세션) 하나의 수명과, 메시지를 턴으로 보내는 순서(대기열)를 맡는다 */
export class SessionRunner {
  readonly sessions = new Map<string, Session>()
  /** 한도 때문에 시작하지 못한 사용자 메시지. 자동 재개 때 재개 메시지 대신 보낸다. */
  readonly unsent = new Map<string, Outgoing>()
  /** 작업 중에 연속으로 보낸 사용자 메시지. 현재 실행이 끝나면 차례로 보낸다. */
  readonly queue = new Map<string, Outgoing[]>()
  readonly limits: LimitHandler
  /** 예기치 않은 종료 후 자동 재시작 횟수(턴이 정상 끝나면 초기화) */
  private crashes = new Map<string, number>()
  /** 에이전트별 살아 있는 백그라운드 서브에이전트 id(background_tasks_changed마다 교체). 프로세스가 끝나거나 닫히면 비운다 */
  private backgroundAgents = new Map<string, string[]>()
  private stream: StreamDeps
  private state: AgentState

  constructor(private d: RunnerDeps) {
    this.state = d.state
    this.limits = new LimitHandler({
      state: d.state,
      notify: d.notify,
      adapterOf: d.adapterOf,
      services: d.services,
      unsent: this.unsent,
      closeSession: (id) => this.close(id),
      dispatch: (loc, out) => this.dispatch(loc, out)
    })
    this.stream = {
      state: d.state,
      notify: d.notify,
      subs: d.subs,
      selfTurn: (id, s) => this.selfTurn(id, s),
      endTurn: (loc, s) => this.endTurn(loc, s),
      setBackground: (id, s, subIds) => {
        this.backgroundAgents.set(id, subIds)
        if (subIds.length === 0 && !s.busy) this.finishWork(id, true) // 턴이 끝난 뒤 마지막 백그라운드 서브가 끝남: 미뤄 둔 정리
      },
      onImage: d.onImage
    }
  }

  /** 턴이 실행 중이거나, 턴이 끝났어도 백그라운드 서브에이전트가 살아 있다(백그라운드 셸만 있으면 아님) */
  isWorking(id: string): boolean {
    return this.state.status(id) === 'running' || this.hasBackground(id)
  }

  // ---------- 세션 수명 ----------

  /** 프로세스를 시작한다. 이미 있거나, 활성 계정이 없거나, 프로젝트 폴더가 없으면 시작하지 않고 false. */
  start(loc: Located): boolean {
    const { agent, project } = loc
    if (this.sessions.has(agent.id)) return false
    const adapter = this.d.adapterOf(agent)
    const account = adapter.accounts?.active()
    if (!account || !account.loggedIn || !fs.existsSync(project)) return false
    const awaiting = new AwaitingTracker((waiting) => this.state.setAwaiting(agent.id, waiting))
    const session: Session = { ...adapter.open(loc, account, awaiting), account, busy: false, interrupted: false, closing: false }
    this.sessions.set(agent.id, session)
    this.state.store.save()
    adapter.begin(loc, session, () => void this.pump(loc, session, awaiting), (text, skipRepeat) => this.failStart(loc, session, text, skipRepeat))
    return true
  }

  /** 세션을 열지 못함: 오류를 남기고 정리한다. skipRepeat: 대화의 마지막 줄이 같은 오류면 다시 남기지 않는다 */
  private failStart(loc: Located, s: Session, text: string, skipRepeat = false): void {
    const { agent } = loc
    if (this.sessions.get(agent.id) !== s) return
    this.sessions.delete(agent.id)
    const last = agent.items.at(-1)
    if (!skipRepeat || last?.kind !== 'system' || last.text !== text) this.state.item(loc, 'system', text)
    this.state.setStatus(agent.id, 'error')
    endConnection(s)
    killTree(s.proc.pid)
  }

  /** 세션을 닫고(작업 중이면 중단 표시) 현재 활성 계정으로 새로 연다. 대기·한도 상태는 해제한다. */
  restart(loc: Located, fresh = false): void {
    const id = loc.agent.id
    const s = this.sessions.get(id)
    this.limits.cancelTimer(id)
    if (s?.busy) this.state.item(loc, 'system', '계정 전환으로 작업을 중단했습니다.')
    this.close(id)
    if (fresh) delete loc.agent.sessionId
    this.state.setStatus(id, 'idle')
    this.start(loc)
    // 중단 직후·한도 대기 중에 쌓인 메시지는 버리지 않고 새 프로세스로 보낸다
    const pending = this.unsent.get(id) ?? this.queue.get(id)?.shift()
    this.unsent.delete(id)
    if (pending) void this.dispatch(loc, pending)
  }

  /** 프로세스를 종료한다(입력 종료 → 잠시 뒤에도 살아 있으면 프로세스 트리 강제 종료). */
  close(agentId: string): void {
    this.d.onStopped(agentId)
    this.d.approvals.clear(agentId)
    this.d.questions.clear(agentId)
    this.backgroundAgents.delete(agentId)
    const s = this.sessions.get(agentId)
    if (!s) return
    this.sessions.delete(agentId)
    disconnect(s)
  }

  /** 앱 종료 시 실행 중인 세션과 타이머를 정리 */
  shutdown(): void {
    this.limits.shutdown()
    for (const id of this.sessions.keys()) { this.d.approvals.clear(id); this.d.questions.clear(id) }
    for (const s of this.sessions.values()) {
      endConnection(s)
      killTreeSync(s.proc.child?.pid ?? s.proc.pid) // 종료 중에는 기다릴 수 없으니 즉시 트리째 정리
    }
    this.sessions.clear()
  }

  // ---------- 보내기·중단 ----------

  /** 다른 에이전트가 보낸 메시지를 보내거나, 작업 중·한도 대기 중이면 대기열에 둔다(true) */
  deliver(loc: Located, out: Outgoing): boolean {
    const id = loc.agent.id
    const s = this.sessions.get(id)
    const status = this.state.status(id)
    const parked = status === 'waiting_limit' || status === 'limited' || this.unsent.has(id)
    if (s?.busy || s?.interrupted || parked) {
      this.enqueue(id, out)
      return true
    }
    void this.dispatch(loc, out)
    return false
  }

  enqueue(agentId: string, out: Outgoing): void {
    const q = this.queue.get(agentId) ?? []
    q.push(out)
    this.queue.set(agentId, q)
  }

  /** 진행 중인 작업만 중단한다(프로세스는 유지). */
  stop(agentId: string): void {
    this.limits.cancelTimer(agentId)
    this.unsent.delete(agentId)
    this.queue.delete(agentId)
    this.d.approvals.clear(agentId)
    this.d.questions.clear(agentId)
    this.d.onStopped(agentId)
    const s = this.sessions.get(agentId)
    if (s?.busy && !s.interrupted) {
      s.interrupted = true
      void s.q.interrupt().catch(() => undefined)
      // 중단 결과가 오지 않으면 프로세스를 새로 연다
      setTimeout(() => {
        const loc = this.state.store.findAgent(agentId)
        if (loc && this.sessions.get(agentId) === s && s.interrupted) {
          this.state.item(loc, 'system', '작업을 중단했습니다.')
          s.busy = false
          this.restart(loc)
        }
      }, INTERRUPT_GRACE_MS).unref()
    } else if (!s && this.state.status(agentId) !== undefined) {
      this.state.setStatus(agentId, 'idle')
    }
  }

  // ---------- 턴 ----------

  /** 활성 계정의 프로세스에 메시지를 한 턴으로 보낸다. 계정이 없거나 한도면 처리한다. */
  async dispatch(loc: Located, out: Outgoing): Promise<void> {
    const id = loc.agent.id
    try {
      const account = this.d.adapterOf(loc.agent).accounts?.active()
      if (!account) {
        this.state.item(loc, 'system', '등록된 계정이 없습니다. 상단의 계정 메뉴에서 계정을 등록하고 로그인하세요.')
        this.queue.delete(id)
        this.state.setStatus(id, 'error')
        return
      }
      if (isLimited(account, Date.now())) {
        this.limits.park(loc, account, out)
        return
      }
      let s = this.sessions.get(id)
      if (s && s.account.id !== account.id) {
        this.close(id)
        s = undefined
      }
      if (!s) {
        this.start(loc)
        s = this.sessions.get(id)
      }
      if (!s) {
        this.state.item(loc, 'system', '에이전트 프로세스를 시작하지 못했습니다. 프로젝트 폴더와 계정 로그인을 확인하세요.')
        this.state.setStatus(id, 'error')
        return
      }
      this.beginTurn(loc, s, out)
    } catch (e) {
      this.queue.delete(id)
      this.state.item(loc, 'system', `오류: ${(e as Error).message}`)
      this.state.setStatus(id, 'error')
    }
  }

  private beginTurn(loc: Located, s: Session, out: Outgoing): void {
    const { agent } = loc
    this.d.subs.clearSubagents(agent.id, true) // 새 턴: 끝난 서브에이전트 목록·대화 초기화(아직 도는 백그라운드 서브는 유지)
    s.busy = true
    s.interrupted = false
    if (out.from) this.d.noteSender(agent.id, out.from)
    this.state.setStatus(agent.id, 'running')
    agent.lastAccountId = s.account.id
    this.state.store.save()
    this.d.adapterOf(agent).startTurn(s, out)
  }

  /** 한 턴이 끝났을 때: 다음 대기 메시지가 있으면 보내고, 없으면 유휴로 */
  private endTurn(loc: Located, s: Session): void {
    const id = loc.agent.id
    s.busy = false
    // 백그라운드 서브가 살아 있으면 그 서브의 작업 중 표시·파일 작업 표시는 목록이 빌 때(또는 프로세스 종료 때) 정리한다
    if (!this.hasBackground(id)) this.finishWork(id, !s.interrupted)
    else if (s.interrupted) this.d.subs.stopCli(id)
    if (s.interrupted) {
      s.interrupted = false
      this.state.item(loc, 'system', '작업을 중단했습니다.')
      this.state.setStatus(id, 'idle')
    }
    this.crashes.delete(id)
    const next = this.queue.get(id)?.shift()
    if (next) this.beginTurn(loc, s, next)
    else if (this.state.status(id) === 'running') this.state.setStatus(id, 'idle')
  }

  private hasBackground(id: string): boolean {
    return (this.backgroundAgents.get(id)?.length ?? 0) > 0
  }

  /** 턴이 끝나 남은 작업 표시 정리: 아직 '작업 중'인 파일 표시를 지우고 running 서브는 중지로 표시 */
  private finishWork(id: string, keepCli = false): void {
    const live = this.d.subs.liveRuns()
    if (live.size > 0) this.d.files.clearAgent(id, live)
    else this.d.files.clearAgent(id)
    this.d.subs.stopSubagents(id, keepCli)
  }

  /**
   * CLI가 사용자 메시지 없이 스스로 연 턴(백그라운드 작업 완료 알림 뒤 등): 메인 출력이 오면 턴이 시작된 것으로 본다.
   * 닫는 중·중단 중이거나 오류·한도 대기 표시 중이면 덮지 않는다. 끝은 result의 endTurn이 처리한다.
   */
  private selfTurn(id: string, s: Session): void {
    if (s.busy || s.closing || s.interrupted) return
    const status = this.state.status(id)
    if (status !== undefined && status !== 'idle') return
    s.busy = true
    this.state.setStatus(id, 'running')
  }

  /** 프로세스의 출력 스트림을 끝까지 처리한다. 스트림이 끝나면 프로세스가 종료된 것이다. */
  private async pump(loc: Located, s: Session, awaiting: AwaitingTracker): Promise<void> {
    const { agent } = loc
    const adapter = this.d.adapterOf(agent)
    const handler = new StreamHandler(this.stream, adapter, loc, s, awaiting)
    try {
      for await (const raw of s.q) {
        if (s.closing) break
        for (const ev of adapter.events(raw)) {
          const pending = handler.handle(ev)
          if (pending) await pending
        }
        if (handler.limit) break
      }
    } catch (e) {
      if (!handler.limit && !s.closing) {
        if (!handler.flushError()) this.state.item(loc, 'system', `오류: ${(e as Error).message}`)
        this.state.setStatus(agent.id, 'error')
      }
    } finally {
      if (!s.closing) handler.flushError() // 결과 없이 끝나도 실행 오류는 남긴다
      if (this.sessions.get(agent.id) === s) {
        this.backgroundAgents.delete(agent.id) // 닫은 경우는 close가 비웠고, 새 프로세스 것일 수 있다
        this.d.onStopped(agent.id) // 프로세스가 스스로 끝남
      }
      this.finishWork(agent.id)
      this.d.approvals.clear(agent.id)
      this.d.questions.clear(agent.id)
      this.state.setAwaiting(agent.id, false)
    }
    if (this.sessions.get(agent.id) !== s) return // 우리가 닫았거나 이미 새 프로세스다
    if (handler.limit) await this.limits.onLimit(loc, s.account, handler.limit.resetsAt)
    else this.onExit(loc, s)
  }

  /** 우리가 닫지 않았는데 프로세스가 끝났다: 다음 메시지가 올 때 새로 연다 */
  private onExit(loc: Located, s: Session): void {
    const id = loc.agent.id
    this.sessions.delete(id)
    this.queue.delete(id)
    if (s.closing) return
    if (this.state.status(id) !== 'error') this.state.item(loc, 'system', '에이전트 프로세스가 종료되었습니다. 다음 메시지를 보내면 다시 시작합니다.')
    this.state.setStatus(id, 'idle')
    const n = (this.crashes.get(id) ?? 0) + 1
    this.crashes.set(id, n)
    if (n > 2) return
    // 짧은 지연 뒤 다시 시작(연속 2회까지만)
    setTimeout(() => {
      const cur = this.state.store.findAgent(id)
      if (cur) this.start(cur)
    }, 3000).unref()
  }
}
