import { describe, expect, it, vi } from 'vitest'
import { AgentManager } from './agentManager'
import type { Store } from './store'

describe('배지 색 변경', () => {
  function setup() {
    const agent: { id: string; name: string; items: never[]; avatarFg?: string; avatarBg?: string } = { id: 'a1', name: 'A', items: [] }
    const save = vi.fn()
    const store = { data: {}, save, findAgent: () => ({ project: 'p', agent }) }
    const mgr = new AgentManager(store as unknown as Store, {} as never, {} as never, { snapshot: vi.fn(), push: vi.fn() })
    return { mgr, agent, save }
  }

  it('글자색·배경색을 따로 저장하고 null이면 기본값으로 되돌린다', () => {
    const { mgr, agent, save } = setup()
    mgr.update('a1', { avatarFg: 'red' })
    mgr.update('a1', { avatarBg: 'blue' })
    expect(agent).toMatchObject({ avatarFg: 'red', avatarBg: 'blue' })
    mgr.update('a1', { avatarFg: null, avatarBg: null })
    expect(agent.avatarFg).toBeUndefined()
    expect(agent.avatarBg).toBeUndefined()
    expect(save).toHaveBeenCalledTimes(3)
  })

  it('프리셋에 없는 색은 거부한다', () => {
    const { mgr, agent } = setup()
    expect(() => mgr.update('a1', { avatarFg: '#ff0000' })).toThrow('글자색')
    expect(agent.avatarFg).toBeUndefined()
  })
})
