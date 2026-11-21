import { describe, expect, it, vi } from 'vitest'
import { normalizeSdkMessage } from '../core/sdkMessages'
import { AgentManager } from './agentManager'
import type { Store } from './store'

// 실제 SDK 캡처 구조(main→planner→worker/verifier, 포그라운드): task_updated(completed)가 task_notification보다 먼저 온다
const sys = (subtype: string, o: Record<string, unknown>) => ({ type: 'system', subtype, ...o })
const start = (id: string, tool: string, type: string, parent?: string) =>
  sys('task_started', { task_id: id, tool_use_id: tool, description: type, subagent_type: type, task_type: 'local_agent', ...(parent ? { parent_task_id: parent } : {}) })
const done = (id: string) => sys('task_updated', { task_id: id, patch: { status: 'completed' } })
const note = (id: string, tool: string, text: string, parent = true) =>
  sys('task_notification', { task_id: id, tool_use_id: tool, status: 'completed', handback: 'send', ...(parent ? { handback_report: { text } } : {}) })

describe('중첩 서브에이전트 보고(task_notification.handback_report)', () => {
  function run(msgs: unknown[]) {
    const push = vi.fn()
    const mgr = new AgentManager({} as unknown as Store, {} as never, {} as never, { snapshot: vi.fn(), push })
    for (const m of msgs) for (const ev of normalizeSdkMessage(m)) if (ev.kind === 'subagent') (mgr as never as { onSubagent(a: string, e: unknown): void }).onSubagent('main', ev)
    const items = (id: string) => push.mock.calls.map((c) => c[0]).filter((p) => p.type === 'item' && p.agentId === id).map((p) => p.item)
    return { items }
  }
  const base = [start('P', 'tP', 'planner'), start('W', 'tW', 'worker', 'P'), start('V', 'tV', 'verifier', 'P')]

  it('worker/verifier 보고가 planner 대화에 peer 말풍선으로 들어간다', () => {
    const { items } = run([...base, done('W'), note('W', 'tW', '워커 보고'), done('V'), note('V', 'tV', '검증 보고')])
    const peers = items('P').filter((i) => i.kind === 'peer')
    expect(peers.map((i) => [i.from, i.text])).toEqual([['worker', '워커 보고'], ['verifier', '검증 보고']])
  })

  it('같은 본문의 직전 peer가 있으면 생략하고, 최상위(parentId 없음) 보고는 만들지 않는다', () => {
    const { items } = run([...base, note('W', 'tW', '같은 본문'), note('W', 'tW', '같은 본문'), note('P', 'tP', '최상위 보고')])
    expect(items('P').filter((i) => i.kind === 'peer')).toHaveLength(1)
    expect(items('W')).toHaveLength(0)
  })
})
