import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AgentManager } from './agentManager'
import { FileService } from './fileService'
import { AwaitingTracker } from './toolHooks'
import type { Store } from './store'

// 실제 흐름: 메인 세션이 Agent 도구로 서브에이전트를 띄우면 서브는 기본으로 백그라운드에서 돌고, 메인 턴은 곧 result로 끝난다(상태 idle).
// 그 뒤에도 서브는 계속 파일을 고치며, CLI는 살아 있는 백그라운드 작업 목록(서브에이전트·셸 등)을 background_tasks_changed로 알린다.
const sub = (id: string) => ({ task_id: id, task_type: 'local_agent', subagent_type: id, description: id })
/** run_in_background 셸(dev 서버 등). 오래 살 수 있어 실행 중 판정에는 세지 않는다 */
const shell = (id: string) => ({ task_id: id, task_type: 'local_bash', description: id })
const bg = (...tasks: object[]) => ({ type: 'system', subtype: 'background_tasks_changed', session_id: 's1', tasks })
const result = { type: 'result', subtype: 'success', is_error: false, result: '', session_id: 's1' }

/** 메시지는 상시 프로세스 출력으로 차례로 처리되고, 함수 단계는 그 앞 메시지까지 처리된 시점에 실행된다. 스트림이 끝나면 프로세스가 끝난 것이다. */
type Step = unknown | (() => void | Promise<void>)

function setup(project: string, makeFiles?: (running: (p: string) => string[], store: unknown) => FileService) {
  const agent = { id: 'a', name: 'A', items: [] }
  const store = {
    data: { marks: {}, logs: {}, settings: {} },
    runtime: new Map<string, { status: string }>(),
    agentsOf: () => [agent],
    findAgent: () => undefined, // 프로세스 종료 뒤 자동 재시작 타이머가 아무것도 하지 않게
    save: vi.fn(),
    addItem: vi.fn((_a: unknown, kind: string, text: string) => ({ id: 'i', ts: 0, kind, text })),
    addLog: vi.fn()
  }
  const ref: { mgr?: AgentManager } = {}
  const files = makeFiles ? makeFiles((p) => ref.mgr?.runningNames(p) ?? [], store) : { clearAgent: vi.fn() }
  const mgr = (ref.mgr = new AgentManager(store as unknown as Store, { active: () => undefined } as never, files as never, { snapshot: vi.fn(), push: vi.fn() }))
  const inner = mgr as unknown as { sessions: Map<string, unknown>; closeSession(id: string): void; pump(loc: unknown, s: unknown, a: AwaitingTracker): Promise<void> }
  const run = async (steps: Step[]): Promise<void> => {
    async function* feed() {
      for (const st of steps) {
        if (typeof st === 'function') await (st as () => void | Promise<void>)()
        else yield st
      }
    }
    const q = Object.assign(feed(), { getContextUsage: async () => ({}), close: () => {} })
    const s = { account: { id: 'acc' }, q, input: { end: () => {} }, proc: {}, busy: true, interrupted: false, closing: false, dirs: new Set() }
    inner.sessions.set(agent.id, s)
    store.runtime.set(agent.id, { status: 'running' }) // 사용자 메시지로 턴이 시작된 상태
    await inner.pump({ project, agent }, s, new AwaitingTracker(() => {}))
  }
  return { mgr, store, run, closeSession: (id: string) => inner.closeSession(id) }
}

describe('백그라운드 서브에이전트가 살아 있으면 실행 중으로 본다(감시기 행위자 추정용)', () => {
  it('턴이 끝나 idle이어도 백그라운드 서브에이전트가 있으면 runningNames에 포함, 빈 목록이 오면 제외. 표시 상태는 바꾸지 않는다', async () => {
    const { mgr, store, run } = setup('p')
    const seen: [string[], string | undefined][] = []
    const look = () => seen.push([mgr.runningNames('p'), store.runtime.get('a')?.status])
    await run([look, result, look, bg(sub('planner')), look, bg(sub('planner'), sub('worker')), look, bg(), look])
    expect(seen).toEqual([
      [['A'], 'running'],
      [[], 'idle'],
      [['A'], 'idle'],
      [['A'], 'idle'],
      [[], 'idle']
    ])
  })

  it('백그라운드 셸만 살아 있으면 턴이 끝난 뒤 실행 중이 아니고, 서브에이전트가 섞이면 실행 중이다', async () => {
    const { mgr, store, run } = setup('p')
    const seen: [string[], string | undefined][] = []
    const look = () => seen.push([mgr.runningNames('p'), store.runtime.get('a')?.status])
    await run([result, bg(shell('npm run dev')), look, bg(shell('npm run dev'), sub('planner')), look, bg(shell('npm run dev')), look])
    expect(seen).toEqual([
      [[], 'idle'],
      [['A'], 'idle'],
      [[], 'idle']
    ])
  })

  it('프로세스가 끝나면 남은 백그라운드 서브에이전트 목록을 비운다', async () => {
    const { mgr, run } = setup('p')
    const seen: string[][] = []
    await run([result, bg(sub('planner')), () => void seen.push(mgr.runningNames('p'))])
    expect(seen).toEqual([['A']])
    expect(mgr.runningNames('p')).toEqual([])
  })

  it('세션을 닫으면(재시작·계정 전환·삭제) 목록을 비운다', async () => {
    const { mgr, run, closeSession } = setup('p')
    const seen: string[][] = []
    await run([result, bg(sub('planner')), () => { closeSession('a'); seen.push(mgr.runningNames('p')) }])
    expect(seen).toEqual([[]])
  })
})

describe('감시기 변경의 행위자: 상위 턴이 끝난 뒤 백그라운드 서브에이전트의 Bash', () => {
  let project: string | undefined
  let service: FileService | undefined
  const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

  afterEach(() => {
    vi.useRealTimers()
    service?.stopWatch()
    if (project) fs.rmSync(project, { recursive: true, force: true })
  })

  /** 오래 걸리는 Bash(스크린샷 스크립트, graphify 등): 훅 호출 뒤 5초가 넘게 지나 감시기가 변경을 잡는다 */
  async function longBash(background: 'sub' | 'shell' | 'none'): Promise<string[]> {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentspace-bg-'))
    project = dir
    const { store, run } = setup(dir, (running, st) => (service = new FileService(st as Store, { onSnapshotChange: () => {}, onFilesChange: () => {}, runningAgentNames: running })))
    await service!.startWatch(dir)
    vi.useFakeTimers({ toFake: ['Date'] })
    await run([
      result,
      ...(background === 'sub' ? [bg(sub('planner'))] : background === 'shell' ? [bg(shell('npm run dev'))] : []),
      async () => {
        service!.onToolStart(dir, { id: 'a', name: 'A' }, 'Bash', { command: 'node shot.js' }, 't1') // 서브 안의 호출도 상위 에이전트로 훅이 온다
        vi.setSystemTime(Date.now() + 6000)
        fs.writeFileSync(path.join(dir, 'shot.png'), 'x')
        await wait(1200)
      }
    ])
    return store.addLog.mock.calls.filter((c) => c[1].kind === 'file_created').map((c) => c[1].agentName as string)
  }

  it('백그라운드 서브에이전트가 살아 있으면 상위 에이전트 이름으로 기록된다', async () => {
    expect(await longBash('sub')).toEqual(['A'])
  })

  it('백그라운드 셸만 살아 있으면(dev 서버 등) 기존처럼 외부로 기록된다(그동안 사용자가 고친 파일을 에이전트로 오기록하지 않게)', async () => {
    expect(await longBash('shell')).toEqual(['외부'])
  })

  it('백그라운드 작업도 실행 중인 턴도 없으면 기존처럼 외부로 기록된다', async () => {
    expect(await longBash('none')).toEqual(['외부'])
  })
})
