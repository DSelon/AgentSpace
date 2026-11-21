import { describe, expect, it, vi } from 'vitest'
import { AgentManager } from './agentManager'
import type { Store } from './store'

describe('에이전트 이름 변경 시 작업 기록 이름 반영', () => {
  function setup() {
    const agent = { id: 'a1', name: 'A', items: [] }
    const data = {
      agents: { p: [agent], q: [] },
      marks: {
        p: {
          'a.txt': { lastBy: 'A', lastAt: 1, lastWorks: [{ agentName: 'A', at: 1 }, { agentName: 'B', at: 2 }] },
          'b.txt': { lastBy: 'B', lastAt: 2 }
        },
        q: { 'c.txt': { lastBy: 'A', lastAt: 3 } }
      },
      logs: {
        p: [{ id: '1', ts: 1, kind: 'file_created', text: '', agentName: 'A' }, { id: '2', ts: 2, kind: 'file_created', text: '', agentName: 'B' }],
        q: [{ id: '3', ts: 3, kind: 'file_created', text: '', agentName: 'A' }]
      }
    }
    const save = vi.fn()
    const snapshot = vi.fn()
    const store = { data, save, findAgent: (id: string) => (id === 'a1' ? { project: 'p', agent } : undefined) }
    const mgr = new AgentManager(store as unknown as Store, {} as never, {} as never, { snapshot, push: vi.fn() })
    return { mgr, data, agent, save, snapshot }
  }

  it('같은 프로젝트의 이전 이름만 새 이름으로 바꾸고 저장·스냅샷을 갱신한다', () => {
    const { mgr, data, agent, save, snapshot } = setup()
    mgr.rename('a1', ' 새 이름 ')
    expect(agent.name).toBe('새 이름')
    expect(data.marks.p['a.txt'].lastBy).toBe('새 이름')
    expect(data.marks.p['a.txt'].lastWorks).toEqual([{ agentName: '새 이름', at: 1 }, { agentName: 'B', at: 2 }])
    expect(data.marks.p['b.txt'].lastBy).toBe('B')
    expect(data.logs.p.map((l) => l.agentName)).toEqual(['새 이름', 'B'])
    expect(data.marks.q['c.txt'].lastBy).toBe('A')
    expect(data.logs.q[0].agentName).toBe('A')
    expect(save).toHaveBeenCalled()
    expect(snapshot).toHaveBeenCalled()
  })
})
