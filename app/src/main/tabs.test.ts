import { describe, expect, it } from 'vitest'
import { restoreTabs } from './tabs'

describe('restoreTabs', () => {
  const saved = { agents: ['a', 'gone', 'b'], activeAgent: 'b', files: ['x.ts', 'del.ts', 'y.ts'], activeFile: 'y.ts', row: 'file' as const }
  it('순서와 활성 탭을 유지하고 사라진 에이전트·파일은 뺀다', () => {
    const r = restoreTabs(saved, new Set(['a', 'b']), (f) => f !== 'del.ts')
    expect(r).toEqual({ agents: ['a', 'b'], activeAgent: 'b', files: ['x.ts', 'y.ts'], activeFile: 'y.ts', row: 'file' })
  })
  it('활성 탭이 사라졌으면 활성은 비운다', () => {
    const r = restoreTabs(saved, new Set(['a']), (f) => f !== 'y.ts')
    expect(r.activeAgent).toBeUndefined()
    expect(r.activeFile).toBeUndefined()
    expect(r.agents).toEqual(['a'])
  })
  it('서브에이전트 등 알 수 없는 id는 제외한다', () => {
    expect(restoreTabs({ ...saved, agents: ['sub1', 'a'] }, new Set(['a']), () => true).agents).toEqual(['a'])
  })
})
