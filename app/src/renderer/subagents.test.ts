import { describe, expect, it } from 'vitest'
import { hasLaterSibling, subAsAgent, subagentName, subagentTree } from './subagents'
import type { AgentMeta } from '../shared/types'

describe('subagentTree', () => {
  const s = (id: string, parentId?: string) => ({ id, description: id, status: 'running' as const, parentId })
  it('부모 아래에 깊이 우선으로, 알 수 없는 부모는 최상위', () => {
    const list = [s('c', 'b'), s('a'), s('b', 'a'), s('d', 'zzz'), s('e', 'a')]
    expect(subagentTree(list).map((x) => `${x.sub.id}${x.depth}`)).toEqual(['a0', 'b1', 'c2', 'e1', 'd0'])
  })
  it('순환이 있어도 끝난다', () => {
    expect(subagentTree([s('a', 'b'), s('b', 'a')])).toEqual([])
  })
})

describe('subagentName', () => {
  it('subagent_type 우선, 없으면 설명, 둘 다 없으면 기본 이름', () => {
    expect(subagentName({ type: 'worker', description: '테스트 실행' })).toBe('worker')
    expect(subagentName({ description: '테스트 실행' })).toBe('테스트 실행')
    expect(subagentName({ description: '' })).toBe('서브에이전트')
  })
})

describe('subAsAgent', () => {
  const agent = (name: string, over: Partial<AgentMeta> = {}): AgentMeta => ({ id: name, name, provider: 'claude', subagents: [], status: 'idle', modelSetting: 'opus', effortSetting: 'medium', permissionSetting: 'auto', ...over })
  it('초상화 색은 부모를 따른다(서브 이름이 다른 에이전트와 같아도)', () => {
    const parent = agent('작업', { avatarFg: 'red', avatarBg: 'blue' })
    const other = agent('기획', { avatarFg: 'green' })
    const s = subAsAgent({ id: 's1', type: other.name, description: '', status: 'running' }, parent)
    expect(s).toMatchObject({ id: 's1', parent: '작업', name: '기획', avatarFg: 'red', avatarBg: 'blue', status: 'running' })
  })
  it('서브에이전트는 부모의 제공자를 따른다', () => {
    const s = subAsAgent({ id: 's1', description: '조사', status: 'running' }, agent('작업', { provider: 'codex' }))
    expect(s.provider).toBe('codex')
  })
  it('부모가 기본색이면 서브도 기본색', () => {
    const s = subAsAgent({ id: 's1', description: '조사', status: 'completed' }, agent('작업'))
    expect([s.avatarFg, s.avatarBg]).toEqual([undefined, undefined])
  })
  it('상태는 실행 중·실패·그 외(휴식)로', () => {
    const st = (status: 'running' | 'completed' | 'failed' | 'stopped') => subAsAgent({ id: 's', description: '', status }, agent('a')).status
    expect([st('running'), st('failed'), st('completed'), st('stopped')]).toEqual(['running', 'error', 'idle', 'idle'])
  })
})

describe('hasLaterSibling', () => {
  const rows = [0, 1, 2, 3, 1, 0].map((depth) => ({ depth }))
  it('같은 깊이의 다음 형제가 더 얕은 행보다 먼저 나오면 참', () => {
    expect(hasLaterSibling(rows, 1, 1)).toBe(true) // 1 -> ... -> 1
    expect(hasLaterSibling(rows, 3, 2)).toBe(false) // 2 아래는 곧 1로 올라감
    expect(hasLaterSibling(rows, 3, 0)).toBe(true)
    expect(hasLaterSibling(rows, 5, 0)).toBe(false)
  })
})
