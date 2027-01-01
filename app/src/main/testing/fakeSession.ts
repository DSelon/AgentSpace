import { vi } from 'vitest'
import type { Actor, ChatItem, PushEvent } from '../../shared/types'
import { AgentManager } from '../agentManager'
import type { FileService } from '../fileService'
import type { AgentRecord, Store } from '../store'
import { AwaitingTracker } from '../toolHooks'

/** 메시지는 상시 프로세스 출력으로 차례로 처리되고, 함수 단계는 그 앞 메시지까지 처리된 시점에 실행된다. 스트림이 끝나면 프로세스가 끝난 것이다. */
export type Step = unknown | (() => void | Promise<void>)

/** 테스트가 닿는 세션 관리(SessionRunner) 내부 */
interface Inner {
  sessions: Map<string, unknown>
  close(id: string): void
  pump(loc: unknown, s: unknown, awaiting: AwaitingTracker): Promise<void>
}

interface FakeSessionOptions {
  project?: string
  agent?: { id?: string; name?: string }
  /** store.data에 합칠 내용(marks, logs 등) */
  data?: Record<string, unknown>
  /** 실제 FileService 등을 쓸 때. running은 mgr.runningAgents */
  files?: (running: (project: string) => Actor[], store: Store, subs: { runningSubagents(project: string): Actor[]; subagentName(agentId: string, subId: string): string | undefined }) => FileService
}

/**
 * 에이전트 1개짜리 AgentManager와 가짜 store·emitter·상시 프로세스. run(steps)은 가짜 Query 스트림으로 출력 처리(pump)를 끝까지 돌린다.
 * 관찰은 공개 API(mgr.items·metas·runningAgents 등)와 가짜 store(addItem 등)·emitter(snapshot/push) 호출 기록으로 한다.
 */
export function fakeSession(opts: FakeSessionOptions = {}) {
  const project = opts.project ?? 'p'
  const agent: AgentRecord = { id: opts.agent?.id ?? 'a', name: opts.agent?.name ?? 'A', items: [] }
  // loggedIn이 없어 새 프로세스를 시작하지 않는다(프로세스 종료 뒤 자동 재시작 타이머가 아무것도 하지 않게)
  const account: { id: string; subscriptionBlockedAt?: number } = { id: 'acc' }
  let seq = 0
  const data = { settings: {}, marks: {}, logs: {}, ...opts.data, agents: { [project]: [agent] } as Record<string, AgentRecord[]> }
  const store = {
    data,
    runtime: new Map<string, { status: string; awaiting?: boolean }>(),
    agentsOf: (p: string) => (data.agents[p] ??= []),
    findAgent: (id: string) => {
      for (const [p, list] of Object.entries(data.agents)) {
        const found = list.find((a) => a.id === id)
        if (found) return { project: p, agent: found }
      }
      return undefined
    },
    save: vi.fn(),
    addItem: vi.fn((a: AgentRecord, kind: ChatItem['kind'], text: string, tool?: string, files?: string[], images?: string[], from?: string, input?: unknown, fromProvider?: 'claude' | 'codex', fullImages?: string[]): ChatItem => {
      const item = { id: `i${++seq}`, ts: 0, kind, text, tool, files, images, ...(fullImages ? { fullImages } : {}), from, input, ...(fromProvider ? { fromProvider } : {}) }
      a.items.push(item)
      return item
    }),
    addLog: vi.fn()
  }
  const notify = { snapshot: vi.fn(), push: vi.fn<(e: PushEvent) => void>() }
  const ref: { mgr?: AgentManager } = {}
  const files = opts.files ? opts.files((p) => ref.mgr?.runningAgents(p) ?? [], store as unknown as Store, { runningSubagents: (p) => ref.mgr?.runningSubagents(p) ?? [], subagentName: (a, s) => ref.mgr?.subagentName(a, s) }) : { clearAgent: vi.fn() }
  const accounts = { active: () => account, setBlocked: (_id: string, at: number | undefined) => void (account.subscriptionBlockedAt = at) }
  const mgr = (ref.mgr = new AgentManager(store as unknown as Store, accounts as never, files as never, notify))
  const inner = mgr['runner'] as unknown as Inner
  /** 사용자 메시지 입력 스트림(beginTurn이 push) */
  const input = { end: vi.fn(), push: vi.fn() }
  /** 승인·질문 대기 추적기. 실제처럼 AgentState.setAwaiting에 연결한다. add는 PermissionRequest 훅 대신 테스트가 부른다 */
  const awaiting = new AwaitingTracker((waiting) => mgr['state'].setAwaiting(agent.id, waiting))

  const run = async (steps: Step[]): Promise<void> => {
    async function* feed() {
      for (const st of steps) {
        if (typeof st === 'function') await (st as () => void | Promise<void>)()
        else yield st
      }
    }
    const q = Object.assign(feed(), { getContextUsage: async () => ({}), close: () => {}, interrupt: async () => {} })
    const s = { account, q, input, proc: {}, busy: true, interrupted: false, closing: false, dirs: new Set() }
    inner.sessions.set(agent.id, s)
    store.runtime.set(agent.id, { status: 'running' }) // 사용자 메시지로 턴이 시작된 상태
    await inner.pump({ project, agent }, s, awaiting)
  }

  /** 화면으로 보낸(push) 대화 한 줄들 */
  const pushed = (agentId: string): ChatItem[] =>
    notify.push.mock.calls.map((c) => c[0]).flatMap((e) => (e.type === 'item' && e.agentId === agentId ? [e.item] : []))

  return {
    mgr,
    store,
    account,
    agent,
    notify,
    files,
    input,
    awaiting,
    run,
    pushed,
    closeSession: (id: string) => inner.close(id),
    /** 상시 프로세스(세션)가 남아 있는지 */
    alive: () => inner.sessions.has(agent.id)
  }
}
