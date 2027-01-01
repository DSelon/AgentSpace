import type { Provider, PushEvent, SubagentMeta } from '../../shared/types'

export interface SubNotify {
  snapshot(): void
  push(e: PushEvent): void
}

export type SubEndStatus = 'completed' | 'failed' | 'stopped'

/** 에이전트별 서브에이전트 목록과 상태, 도구로 부른 실행의 소속(런타임 전용, 저장하지 않는다). 바뀌면 notify로 알린다 */
export class SubRoster {
  /** 에이전트별 서브에이전트(런타임 전용. setStatus가 runtime을 덮어쓰므로 따로 둔다) */
  private subagents = new Map<string, SubagentMeta[]>()
  /**
   * 도구(run_subagent)로 부른 서브: 실행 id(=서브 id) -> 부른 메인 에이전트 id. 그 실행의 출력은 실행 id를 에이전트 id로 넘기며,
   * 목록은 메인 에이전트 것을 쓰고 상위가 없는 것은 그 실행 서브의 자식이 된다
   */
  private runOwners = new Map<string, string>()
  /** 지금 실행 중인 실행 id. 이 서브와 그 아래는 호출자의 턴이 끝나거나 새로 시작해도 건드리지 않는다 */
  private live = new Set<string>()

  constructor(
    private notify: SubNotify,
    private providerOf: (agentId: string) => Provider
  ) {}

  /** 에이전트의 서브에이전트 목록(없으면 빈 목록). 실행 id면 부른 메인 에이전트의 목록 */
  list(agentId: string): SubagentMeta[] {
    return this.subagents.get(this.owner(agentId)) ?? []
  }

  owner(agentId: string): string {
    return this.runOwners.get(agentId) ?? agentId
  }

  rootOf(agentId: string): string | undefined {
    return this.runOwners.has(agentId) ? agentId : undefined
  }

  /** 에이전트(실행 id가 아닌 목록의 주인)의 제공자 */
  aiOf(agentId: string): Provider {
    return this.providerOf(agentId)
  }

  /** 상위 서브(없으면 에이전트)의 AI. 말풍선의 보낸 쪽 아이콘과 보고 규칙의 기준 */
  senderAi(owner: string, parentId: string | undefined): Provider {
    return this.list(owner).find((s) => s.id === parentId)?.provider ?? this.providerOf(owner)
  }

  add(owner: string, meta: SubagentMeta): void {
    const list = this.subagents.get(owner) ?? []
    list.push(meta)
    this.subagents.set(owner, list)
  }

  /** 목록을 바꾼다(비면 지운다) */
  replace(owner: string, list: SubagentMeta[]): void {
    if (list.length > 0) this.subagents.set(owner, list)
    else this.subagents.delete(owner)
  }

  /** 서브에이전트 하나를 고쳐 쓰고, 바뀌었으면(변경 함수가 true) 스냅샷을 보낸다 */
  change(agentId: string, subId: string | undefined, change: (s: SubagentMeta) => boolean): void {
    const sub = subId ? this.list(agentId).find((s) => s.id === subId) : undefined
    if (sub && change(sub)) this.notify.snapshot()
  }

  setStatus(agentId: string, subId: string, status: SubEndStatus): void {
    this.change(agentId, subId, (s) => (s.status === status ? false : ((s.status = status), true)))
  }

  underLive(list: SubagentMeta[], sub: SubagentMeta): boolean {
    for (let s: SubagentMeta | undefined = sub; s; s = list.find((x) => x.id === s!.parentId)) if (this.live.has(s.id)) return true
    return false
  }

  /** 아직 도는 실행과 그 아래 서브의 id들(호출자의 파일 작업 표시를 남길 대상) */
  liveRuns(): ReadonlySet<string> {
    return new Set([...this.subagents.values()].flatMap((list) => list.filter((s) => this.underLive(list, s)).map((s) => s.id)))
  }

  /** 실행을 메인 에이전트의 것으로 등록하고 도는 중으로 표시한다 */
  openRun(owner: string, runId: string): void {
    this.runOwners.set(runId, owner)
    this.live.add(runId)
  }

  /** 실행이 끝남: 서브 상태를 바꾸고 그 아래에 남은 작업 중 서브는 중지 */
  endRun(runId: string, status: SubEndStatus): void {
    this.live.delete(runId)
    const list = this.list(runId)
    const under = (s: SubagentMeta): boolean => {
      for (let p = list.find((x) => x.id === s.parentId); p; p = list.find((x) => x.id === p!.parentId)) if (p.id === runId) return true
      return false
    }
    for (const s of list) {
      if (s.id === runId) s.status = status
      else if (s.status === 'running' && under(s) && !this.underLive(list, s)) s.status = 'stopped'
    }
    this.notify.snapshot()
  }

  /** 에이전트의 실행을 모두 잊는다 */
  forgetRuns(agentId: string): void {
    for (const [run, owner] of this.runOwners) if (owner === agentId) {
      this.runOwners.delete(run)
      this.live.delete(run)
    }
  }

  /** 작업 중단: CLI로 부른 것도 중지 */
  stopCli(agentId: string): void {
    for (const s of this.list(agentId)) if (s.provider && s.status === 'running' && !this.underLive(this.list(agentId), s)) this.change(agentId, s.id, (x) => ((x.status = 'stopped'), true))
  }

  /** 실행이 끝났는데 아직 running인 서브에이전트는 중지로 표시. keepCli: CLI로 부른 것은 셸 결과가 올 때까지 둔다(턴이 끝나도 명령은 돈다) */
  stopRunning(agentId: string, keepCli = false): void {
    const list = this.subagents.get(agentId) ?? []
    const running = list.filter((s) => s.status === 'running' && !(keepCli && s.provider) && !this.underLive(list, s))
    if (running.length === 0) return
    for (const s of running) s.status = 'stopped'
    this.notify.snapshot()
  }
}
