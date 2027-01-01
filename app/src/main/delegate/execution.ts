import type { AgentEvent } from '../../core/sdkMessages'
import type { Account } from '../../shared/types'
import { disconnect, endConnection } from '../agents/runner'
import { StreamHandler, type StreamDeps } from '../agents/stream'
import type { Located, ProviderAdapter, Session } from '../agents/types'
import { killTreeSync } from '../processTree'
import { AwaitingTracker } from '../toolHooks'

/** 세션이 열렸다는 알림(init)을 기다리는 최대 시간 */
const START_TIMEOUT_MS = 120_000
/** 턴이 끝난 뒤 남았던 백그라운드 서브가 끝나고, 그 결과로 이어지는 턴을 기다리는 시간 */
const FOLLOW_UP_MS = 15_000

export interface ExecutionResult {
  status: 'completed' | 'failed' | 'stopped'
  /** 실패·중단 사유 */
  error?: string
  /** 한도 도달이면 초기화 시각(ms, 모르면 없음) */
  limit?: { resetsAt?: number }
  /** 실패 안내가 이미 대화에 남았다 */
  shown?: boolean
}

type Init = Extract<AgentEvent, { kind: 'init' }>

export interface ExecutionOptions {
  adapter: ProviderAdapter
  loc: Located
  account: Account
  prompt: string
  deps: Pick<StreamDeps, 'state' | 'notify' | 'subs' | 'onImage'>
  /** init을 보고 요청과 다르면 사유를 돌려준다(그러면 실행하지 않는다) */
  verify(init: Init): string | undefined
  /** 확인이 끝나 출력을 반영하기 직전 */
  onStart(): void
  /** 세션이 열리면 호출자가 쓸 수 있게 알린다(권한 변경 반영) */
  onSession(session: Session | undefined): void
}

/** 도구로 부른 서브 하나의 실행: 세션 열기 → 확인 → 한 턴 → 닫기. 메인 에이전트와 같은 어댑터·StreamHandler를 쓴다 */
export class Execution {
  /** 확인이 끝나 서브가 만들어지면 true, 그 전에 끝나면 false */
  readonly started: Promise<boolean>
  readonly done: Promise<ExecutionResult>
  private resolveStarted!: (ok: boolean) => void
  private resolveDone!: (r: ExecutionResult) => void
  private session: Session | undefined
  private running = false
  private finished = false
  private background: string[] = []
  private turnEnded = false
  private failure: string | undefined
  private startTimer: NodeJS.Timeout
  private followUp: NodeJS.Timeout | undefined

  constructor(private o: ExecutionOptions) {
    this.started = new Promise((r) => (this.resolveStarted = r))
    this.done = new Promise((r) => (this.resolveDone = r))
    this.startTimer = setTimeout(() => this.finish({ status: 'failed', error: '세션이 시작되지 않았습니다(응답 없음).' }), START_TIMEOUT_MS)
    this.startTimer.unref?.()
    try {
      this.open()
    } catch (e) {
      this.finish({ status: 'failed', error: (e as Error).message })
    }
  }

  private open(): void {
    const { adapter, loc, account } = this.o
    const awaiting = new AwaitingTracker(() => undefined) // 대기 표시는 호출자의 승인·질문 대기열이 맡는다
    const session: Session = { ...adapter.open(loc, account, awaiting), account, busy: true, interrupted: false, closing: false }
    this.session = session
    this.o.onSession(session)
    adapter.begin(loc, session, () => void this.pump(session, awaiting), (text) => this.finish({ status: 'failed', error: text }))
    if (adapter.initOnFirstTurn) this.send(session)
  }

  private send(session: Session): void {
    this.o.adapter.startTurn(session, { text: this.o.prompt, attachments: [] })
  }

  private async pump(session: Session, awaiting: AwaitingTracker): Promise<void> {
    const { adapter, loc, deps } = this.o
    const handler = new StreamHandler(
      {
        ...deps,
        selfTurn: () => this.resume(),
        endTurn: (_loc, _s, failure) => this.endTurn(failure),
        setBackground: (_id, _s, ids) => this.setBackground(ids)
      },
      adapter,
      loc,
      session,
      awaiting
    )
    try {
      for await (const raw of session.q) {
        if (this.finished) return
        for (const ev of adapter.events(raw)) {
          if (!this.running) {
            if (!this.beforeInit(ev)) continue
            this.running = true
            clearTimeout(this.startTimer)
            this.o.onStart()
            this.resolveStarted(true)
            handler.handle(ev)
            if (!adapter.initOnFirstTurn) this.send(session)
            continue
          }
          const pending = handler.handle(ev)
          if (pending) await pending
          if (this.finished) return
        }
        if (handler.limit) return this.finish({ status: 'failed', error: '사용량 한도에 도달했습니다.', limit: handler.limit })
      }
      this.fail(handler, '에이전트 프로세스가 종료되었습니다.')
    } catch (e) {
      this.fail(handler, (e as Error).message)
    }
  }

  /** 결과 없이 출력이 끝남: 아직 알리지 않은 실행 오류가 있으면 그것이 사유다 */
  private fail(handler: StreamHandler, error: string): void {
    if (this.finished) return
    const shown = handler.flushError()
    this.finish(shown ? { status: 'failed', error: shown, shown: true } : { status: 'failed', error })
  }

  /** init 전의 이벤트. 요청대로 열렸으면 true, 실패면 끝낸다 */
  private beforeInit(ev: AgentEvent): boolean {
    if (ev.kind === 'init') {
      const error = this.o.verify(ev)
      if (error) this.finish({ status: 'failed', error })
      return !error
    }
    const rejected = ev.kind === 'limitReached' || (ev.kind === 'rateLimit' && ev.info.status === 'rejected') || (ev.kind === 'assistantError' && ev.error === 'rate_limit')
    if (rejected) this.finish({ status: 'failed', error: '사용량 한도에 도달했습니다.', limit: {} })
    else if (ev.kind === 'result' && !ev.ok) this.finish({ status: 'failed', error: ev.text || '알 수 없는 오류' })
    return false
  }

  /** 끝난 줄 알았는데 CLI가 스스로 다음 턴을 열었다 */
  private resume(): void {
    this.turnEnded = false
    clearTimeout(this.followUp)
  }

  private endTurn(failure: string | undefined): void {
    this.failure = failure
    this.turnEnded = true
    if (this.background.length === 0) this.complete()
  }

  /** 백그라운드 서브가 남아 있으면 프로세스를 닫지 않는다(닫으면 그 서브가 죽는다) */
  private setBackground(ids: string[]): void {
    this.background = ids
    clearTimeout(this.followUp)
    if (ids.length === 0 && this.turnEnded) {
      this.followUp = setTimeout(() => this.complete(), FOLLOW_UP_MS)
      this.followUp.unref?.()
    }
  }

  private complete(): void {
    this.finish(this.failure === undefined ? { status: 'completed' } : { status: 'failed', error: this.failure, shown: true })
  }

  /** 프로세스를 닫아 멈춘다(기록은 CLI가 진행하며 디스크에 남긴다) */
  stop(error = '작업을 중단했습니다.'): void {
    this.finish({ status: 'stopped', error })
  }

  /** 앱 종료: 기다릴 수 없으니 곧바로 트리째 정리 */
  kill(): void {
    if (this.finished) return
    const s = this.session
    if (s) {
      endConnection(s)
      killTreeSync(s.proc.child?.pid ?? s.proc.pid)
      this.session = undefined
    }
    this.finish({ status: 'stopped', error: '앱이 종료되었습니다.' })
  }

  private finish(result: ExecutionResult): void {
    if (this.finished) return
    this.finished = true
    clearTimeout(this.startTimer)
    clearTimeout(this.followUp)
    if (this.session) {
      disconnect(this.session)
      this.o.onSession(undefined)
    }
    this.resolveStarted(false)
    this.resolveDone(result)
  }
}
