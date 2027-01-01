import { describe, expect, it } from 'vitest'
import { activeFilterCount, EMPTY_LOG_FILTER, filterLogs, logActorOptions, logText, withCurrentNames } from './logs'
import { avatarLook } from './avatar'
import type { ActivityEntry, ActivityKind } from '../shared/types'

describe('logText', () => {
  it('유형을 나타내는 머리말만 줄인다', () => {
    expect(logText({ kind: 'account_switch', text: '계정 전환: 계정 1 → 계정 2' })).toBe('계정 1 → 계정 2')
    expect(logText({ kind: 'limit_reached', text: '사용량 한도 도달: 계정 1' })).toBe('계정 1')
    expect(logText({ kind: 'file_created', text: 'a.ts 생성' })).toBe('a.ts 생성')
  })
})

describe('filterLogs', () => {
  const e = (id: string, ts: number, kind: ActivityKind, agentName: string): ActivityEntry => ({ id, ts, kind, text: '', agentName })
  const logs = [e('1', 100, 'limit_reached', 'A'), e('2', 200, 'account_switch', 'B'), e('3', 300, 'file_created', 'A')]
  it('조건이 비면 전부', () => {
    expect(filterLogs(logs, EMPTY_LOG_FILTER)).toHaveLength(3)
    expect(activeFilterCount(EMPTY_LOG_FILTER)).toBe(0)
  })
  it('내용·에이전트·시각을 함께 건다', () => {
    expect(filterLogs(logs, { kinds: ['file_created', 'limit_reached'], agents: [{ agentName: 'A' }] }).map((l) => l.id)).toEqual(['1', '3'])
    expect(filterLogs(logs, { kinds: [], agents: [], from: 150, to: 250 }).map((l) => l.id)).toEqual(['2'])
    expect(filterLogs(logs, { kinds: [], agents: [], from: 200 }).map((l) => l.id)).toEqual(['2', '3'])
    expect(activeFilterCount({ kinds: ['file_created'], agents: [{ agentName: 'A' }], from: 1 })).toBe(3)
  })
})

describe('서브에이전트 로그 필터', () => {
  const log = (agentName: string, sub?: string): ActivityEntry => ({ id: Math.random().toString(), ts: 1, kind: 'file_created', text: '', agentName, ...(sub ? { sub } : {}) })
  const logs = [log('A'), log('A', 'Explore'), log('A', 'A'), log('B')]
  it('서브에이전트를 별도 항목으로 걸러낸다(부모 필터는 부모가 직접 한 일만)', () => {
    expect(filterLogs(logs, { kinds: [], agents: [{ agentName: 'A', sub: 'Explore' }] })).toEqual([logs[1]])
    expect(filterLogs(logs, { kinds: [], agents: [{ agentName: 'A' }] })).toEqual([logs[0]])
    expect(filterLogs(logs, { kinds: [], agents: [{ agentName: 'A', sub: 'A' }] })).toEqual([logs[2]])
  })
  it('필터 선택지는 에이전트 아래에 로그에 기록된 서브를 둔다(끝나거나 지워진 서브 포함, 부모 이름이 같은 서브도 별개)', () => {
    const [a, b] = [{ agentName: 'A', agentId: 'a' }, { agentName: 'B', agentId: 'b' }]
    expect(logActorOptions([{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }], logs)).toEqual([a, { ...a, sub: 'Explore' }, { ...a, sub: 'A' }, b])
  })
})

describe('이름이 같은 에이전트의 구분', () => {
  const agents = [
    { id: 'r', name: '메인', provider: 'claude' as const, avatarFg: 'red', avatarBg: 'red' },
    { id: 'd', name: '메인', provider: 'codex' as const },
    { id: 'g', name: '혼자', provider: 'antigravity' as const, avatarFg: 'teal', avatarBg: 'blue' }
  ]
  it('초상화는 id가 있으면 id로만 찾고, 목록에 없으면 같은 이름의 것을 빌리지 않는다', () => {
    expect(avatarLook(agents, { agentName: '메인', agentId: 'r' })).toEqual({ fg: 'red', bg: 'red', provider: 'claude' })
    expect(avatarLook(agents, { agentName: '메인', agentId: 'd' })).toEqual({ provider: 'codex' })
    expect(avatarLook(agents, { agentName: '혼자', agentId: '지운 id' })).toEqual({})
  })
  it('id 없는 옛 기록은 이름으로 찾되, 서로 다른 색·제공자는 비운다', () => {
    expect(avatarLook(agents, { agentName: '혼자' })).toEqual({ fg: 'teal', bg: 'blue', provider: 'antigravity' })
    expect(avatarLook(agents, { agentName: '메인' })).toEqual({})
    const same = [agents[0], { ...agents[0], id: 'r2' }]
    expect(avatarLook(same, { agentName: '메인' })).toEqual({ fg: 'red', bg: 'red', provider: 'claude' })
  })
  const e = (id: string, agentId?: string, sub?: string): ActivityEntry => ({ id, ts: 1, kind: 'file_created', text: '', agentName: '메인', ...(agentId ? { agentId } : {}), ...(sub ? { sub } : {}) })
  const logs = [e('red', 'r'), e('default', 'd'), e('old'), e('redSub', 'r', 'Explore'), e('oldSub', undefined, '옛 서브')]
  it('로그 필터는 둘을 구분하고, id 없는 옛 로그는 이름이 같은 쪽을 골라도 보인다', () => {
    const ids = (agentId: string, sub?: string): string[] => filterLogs(logs, { kinds: [], agents: [{ agentName: '메인', agentId, ...(sub ? { sub } : {}) }] }).map((l) => l.id)
    expect(ids('r')).toEqual(['red', 'old'])
    expect(ids('d')).toEqual(['default', 'old'])
    expect(ids('r', 'Explore')).toEqual(['redSub'])
    expect(ids('d', '옛 서브')).toEqual(['oldSub'])
  })
  it('필터 선택지의 서브는 그 에이전트의 것과 id 없는 옛 것만', () => {
    const options = logActorOptions(agents.slice(0, 2), logs).map((a) => `${a.agentId}:${a.sub ?? ''}`)
    expect(options).toEqual(['r:', 'r:Explore', 'r:옛 서브', 'd:', 'd:옛 서브'])
  })
})

describe('에이전트 이름과 겹치는 기록 이름, 필터 선택 뒤의 이름 변경', () => {
  const agents = [{ id: 'u', name: '사용자', provider: 'claude' as const, avatarFg: 'red', avatarBg: 'red' }]
  const log = (id: string, agentName: string, agentId?: string): ActivityEntry => ({ id, ts: 1, kind: 'file_created', text: '', agentName, ...(agentId ? { agentId } : {}) })

  it('이름이 사용자인 에이전트의 색·필터가 id 없는 사용자 기록에 번지지 않는다', () => {
    expect(avatarLook(agents, { agentName: '사용자' })).toEqual({})
    expect(avatarLook(agents, { agentName: '사용자', agentId: 'u' }).fg).toBe('red')
    const logs = [log('mine', '사용자', 'u'), log('user', '사용자')]
    expect(filterLogs(logs, { kinds: [], agents: [{ agentName: '사용자', agentId: 'u' }] })).toEqual([logs[0]])
  })

  it('고른 뒤 이름을 바꾸면 id 없는 옛 로그도 지금 이름으로 찾는다', () => {
    const selected = [{ agentName: '옛 이름', agentId: 'a' }]
    const logs = [log('new', '새 이름', 'a'), log('bare', '새 이름'), log('other', '옛 이름')]
    const current = withCurrentNames(selected, [{ id: 'a', name: '새 이름' }])
    expect(filterLogs(logs, { kinds: [], agents: current }).map((l) => l.id)).toEqual(['new', 'bare'])
  })
})
