import { describe, expect, it } from 'vitest'
import { fakeSession } from './testing/fakeSession'

describe('에이전트 이름 변경 시 작업 기록 이름 반영', () => {
  function setup() {
    const data = {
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
    const { mgr, agent, store, notify } = fakeSession({ project: 'p', agent: { id: 'a1' }, data })
    return { mgr, data, agent, save: store.save, snapshot: notify.snapshot }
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

describe('이름이 같은 에이전트의 이름 변경', () => {
  const data = () => ({
    marks: { p: { 'a.txt': { lastBy: 'A', lastById: 'a1', lastAt: 1, lastWorks: [{ agentName: 'A', agentId: 'a1', at: 1 }, { agentName: 'A', agentId: 'a2', at: 2 }, { agentName: 'A', at: 3 }] } } },
    logs: { p: [{ id: '1', ts: 1, kind: 'file_created', text: '', agentName: 'A', agentId: 'a1' }, { id: '2', ts: 2, kind: 'file_created', text: '', agentName: 'A', agentId: 'a2' }, { id: '3', ts: 3, kind: 'file_created', text: '', agentName: 'A' }] }
  })

  it('그 id의 기록만 바꾸고, id 없는 기록은 같은 이름의 에이전트가 더 있으면 그대로 둔다', () => {
    const d = data()
    const { mgr, store } = fakeSession({ project: 'p', agent: { id: 'a1' }, data: d })
    store.data.agents.p.push({ id: 'a2', name: 'A', items: [] })
    mgr.rename('a1', '새 이름')
    expect(d.marks.p['a.txt'].lastBy).toBe('새 이름')
    expect(d.marks.p['a.txt'].lastWorks.map((w) => w.agentName)).toEqual(['새 이름', 'A', 'A'])
    expect(d.logs.p.map((l) => l.agentName)).toEqual(['새 이름', 'A', 'A'])
  })

  it('같은 이름이 더 없으면 id 없는 기록도 함께 바꾼다', () => {
    const d = data()
    const { mgr } = fakeSession({ project: 'p', agent: { id: 'a1' }, data: d })
    mgr.rename('a1', '새 이름')
    expect(d.logs.p.map((l) => l.agentName)).toEqual(['새 이름', 'A', '새 이름'])
    expect(d.marks.p['a.txt'].lastWorks.map((w) => w.agentName)).toEqual(['새 이름', 'A', '새 이름'])
  })
})

describe('에이전트 순서 변경', () => {
  it('주어진 순서로 배열을 바꾸고 목록에 없는 에이전트는 뒤에 둔 채 저장·스냅샷한다', () => {
    const { mgr, store, notify } = fakeSession({ project: 'p', agent: { id: 'a1' } })
    const list = store.data.agents.p
    list.push({ id: 'a2', name: 'B', items: [] }, { id: 'a3', name: 'C', items: [] })
    mgr.reorder('p', ['a3', 'a1'])
    expect(list.map((a) => a.id)).toEqual(['a3', 'a1', 'a2'])
    expect(store.save).toHaveBeenCalled()
    expect(notify.snapshot).toHaveBeenCalled()
  })
})

describe('기록 이름과 겹치는 에이전트의 이름 변경', () => {
  it('이름이 사용자인 에이전트를 바꿔도 id 없는 사용자 기록은 그대로다', () => {
    const data = { marks: { p: { 'a.txt': { lastBy: '사용자', lastAt: 1 } } }, logs: { p: [{ id: '1', ts: 1, kind: 'file_created', text: '', agentName: '사용자' }, { id: '2', ts: 2, kind: 'file_created', text: '', agentName: '사용자', agentId: 'a1' }] } }
    const { mgr } = fakeSession({ project: 'p', agent: { id: 'a1', name: '사용자' }, data })
    mgr.rename('a1', '새 이름')
    expect(data.marks.p['a.txt'].lastBy).toBe('사용자')
    expect(data.logs.p.map((l) => l.agentName)).toEqual(['사용자', '새 이름'])
  })
})
