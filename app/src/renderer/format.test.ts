import { describe, expect, it } from 'vitest'
import { avatarLook, withCurrentNames, logActorOptions, initials, isLatin, pickedSwatch, activeFilterCount, EMPTY_LOG_FILTER, filterLogs, formatReset, logText, matchCommands, modelLabel, slashQuery, splitSkill, statusView, formatSize, subAsAgent, subagentName, subagentTree, hasLaterSibling, usageView, shownUsage } from './format'
import type { ActivityEntry, ActivityKind, AgentMeta, UsageWindow } from '../shared/types'

describe('formatReset', () => {
  const now = new Date(2026, 10, 15, 14, 0).getTime()
  it('24시간 이내면 시간만', () => {
    expect(formatReset(new Date(2026, 10, 15, 18, 5).getTime(), now)).toBe('18:05')
    expect(formatReset(new Date(2026, 10, 16, 0, 30).getTime(), now)).toBe('00:30')
  })
  it('24시간 초과면 날짜만', () => {
    expect(formatReset(new Date(2026, 10, 17, 9, 0).getTime(), now)).toBe('11/17')
    expect(formatReset(new Date(2026, 11, 1, 9, 0).getTime(), now)).toBe('12/01')
  })
  it('경계: 정확히 24시간은 시간, 1분 초과는 날짜', () => {
    expect(formatReset(now + 86_400_000, now)).toBe('14:00')
    expect(formatReset(now + 86_400_000 + 60_000, now)).toBe('11/16')
  })
  it('이미 지난 시각은 시간', () => {
    expect(formatReset(now - 1, now)).toBe('13:59')
    expect(formatReset(now - 3 * 86_400_000, now)).toBe('14:00')
  })
})

describe('shownUsage', () => {
  const win = (label: string, mins: number) => ({ status: 'allowed' as const, updatedAt: 0, label, mins })
  const usage = { a: win('Gemini 5시간', 300), b: win('Gemini 주간', 10080), c: win('Claude and GPT 5시간', 300) }

  it('Antigravity는 Gemini 구간만 접두사 없이, 다른 제공자는 그대로', () => {
    expect(shownUsage('antigravity', usage).map((w) => w.label)).toEqual(['5시간', '주간'])
    expect(shownUsage('claude', usage)).toHaveLength(3)
    expect(shownUsage('codex', usage)).toHaveLength(3)
  })
})

describe('usageView', () => {
  const now = new Date(2026, 10, 15, 14, 0).getTime()
  const w = (o: Partial<UsageWindow>): UsageWindow => ({ status: 'allowed', updatedAt: now - 60_000, ...o })
  it('조회 실패 뒤의 구간은 미확인으로 두고, 초기화 시각이 지났으면 0%로 보지 않고 비운다', () => {
    expect(usageView(w({ utilizationPercent: 40, resetsAt: now + 3_600_000 }), now, now)).toMatchObject({ percent: '40%', unconfirmed: true, updated: expect.stringContaining('조회 실패') })
    expect(usageView(w({ utilizationPercent: 91, resetsAt: now - 1 }), now, now)).toMatchObject({ percent: '', value: undefined, reset: '', unconfirmed: true })
    expect(usageView(w({ utilizationPercent: 91, resetsAt: now - 1 }), now, now - 120_000)).toMatchObject({ percent: '0%' })
  })
  it('값이 있으면 반올림한 사용률과 초기화 시각', () => {
    expect(usageView(w({ utilizationPercent: 37.6, resetsAt: now + 3_600_000 }), now)).toMatchObject({ percent: '38%', value: 38, reset: '15:00' })
  })
  it('초기화 시각이 지난 구간은 새 구간이 시작됐으므로 0%(초기화 시각은 다음 조회로 채운다)', () => {
    expect(usageView(w({ utilizationPercent: 100, resetsAt: now }), now)).toMatchObject({ percent: '0%', value: 0, reset: '' })
    expect(usageView(w({ resetsAt: now - 1 }), now)).toMatchObject({ percent: '0%', value: 0 })
  })
  it('한 번도 받은 적 없으면 자리표시 문자 없이 빈 칸', () => {
    const v = usageView(undefined, now)
    expect([v.percent, v.value, v.reset]).toEqual(['', undefined, ''])
  })
  it('한 칸만 없으면 그 칸만 빈다', () => {
    expect(usageView(w({ utilizationPercent: 5 }), now)).toMatchObject({ percent: '5%', value: 5, reset: '' })
    expect(usageView(w({ resetsAt: now + 3_600_000 }), now)).toMatchObject({ percent: '', value: undefined, reset: '15:00' })
  })
})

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

describe('slash', () => {
  it('슬래시 입력 중일 때만 접두어를 돌려준다', () => {
    expect(slashQuery('/')).toBe('')
    expect(slashQuery('/re')).toBe('re')
    expect(slashQuery('/rename 하하')).toBeUndefined()
    expect(slashQuery('hi /x')).toBeUndefined()
  })
  it('접두어 일치가 먼저, 포함 일치가 뒤', () => {
    const list = [{ name: 'code-review' }, { name: 'review' }, { name: 'rename' }]
    expect(matchCommands(list, 're').map((c) => c.name)).toEqual(['review', 'rename', 'code-review'])
    expect(matchCommands(list, '')).toHaveLength(3)
  })
})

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

describe('initials', () => {
  it('앞 2글자, 첫 글자만 대문자', () => {
    expect(initials('worker')).toBe('Wo')
    expect(initials('Agent 1')).toBe('Ag')
    expect(initials('김철수')).toBe('김철')
    expect(initials('a')).toBe('A')
    expect(initials('😀😀x')).toBe('😀😀')
  })
  it('라틴 문자·숫자만 한글 크기로 키울 글자로 본다', () => {
    expect(['W', 'o', 'é', '1', '0'].map(isLatin)).toEqual([true, true, true, true, true])
    expect(['가', 'ㄱ', '😀', '_', ' ', '漢'].map(isLatin)).toEqual([false, false, false, false, false, false])
  })
})

describe('pickedSwatch', () => {
  it('미지정(한 번도 안 바꿈·기본값으로 되돌림)이면 기본 견본, 프리셋이면 그 견본', () => {
    expect(pickedSwatch(undefined)).toBe('default')
    expect(pickedSwatch('red')).toBe('red')
    expect(pickedSwatch('gray')).toBe('gray')
  })
  it('프리셋에 없는 값은 배지가 기본색으로 보이므로 기본 견본', () => {
    expect(pickedSwatch('#ff0000')).toBe('default')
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

describe('modelLabel', () => {
  it('목록의 모델 이름으로, 없으면 대시', () => {
    expect(modelLabel('claude-opus-4-5-20251101', ['opus', 'sonnet'])).toBe('Opus')
    expect(modelLabel('foo-1', ['opus'])).toBe('foo-1')
    expect(modelLabel(undefined, ['opus'])).toBe('—')
  })
})

describe('statusView', () => {
  it('running 중 승인·질문 대기만 대기 중, 그 밖의 비실행 상태는 모두 휴식 중', () => {
    expect(statusView('running').tone).toBe('work')
    expect(statusView('running', true).tone).toBe('wait')
    for (const s of ['idle', 'waiting_limit', 'limited', 'error'] as const) expect(statusView(s, true).tone).toBe('rest')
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

describe('splitSkill', () => {
  it('맨 앞 스킬 문구만 나눈다', () => {
    expect(splitSkill('/work 로그인 고쳐줘')).toEqual({ skill: '/work', rest: ' 로그인 고쳐줘' })
    expect(splitSkill('/work')).toEqual({ skill: '/work', rest: '' })
    expect(splitSkill('/plugin:run-it\n내용')).toEqual({ skill: '/plugin:run-it', rest: '\n내용' })
  })
  it('스킬이 아닌 글은 그대로 둔다', () => {
    expect(splitSkill('안녕 /work')).toEqual({ skill: '', rest: '안녕 /work' })
    expect(splitSkill('/usr/bin/node')).toEqual({ skill: '', rest: '/usr/bin/node' })
    expect(splitSkill('/')).toEqual({ skill: '', rest: '/' })
  })
})

describe('formatSize', () => {
  const KB = 1024
  const MB = KB * 1024
  const GB = MB * 1024
  it('1024 미만은 B', () => {
    expect(formatSize(0)).toBe('0B')
    expect(formatSize(512)).toBe('512B')
    expect(formatSize(1023)).toBe('1023B')
  })
  it('소수 1자리, .0은 생략', () => {
    expect(formatSize(KB)).toBe('1KB')
    expect(formatSize(1536)).toBe('1.5KB')
    expect(formatSize(KB + 1)).toBe('1KB')
    expect(formatSize(Math.round(3.4 * MB))).toBe('3.4MB')
    expect(formatSize(2 * GB)).toBe('2GB')
  })
  it('반올림해 1024가 되면 다음 단위', () => {
    expect(formatSize(MB - 52)).toBe('1023.9KB')
    expect(formatSize(MB - 51)).toBe('1MB')
    expect(formatSize(MB - 1)).toBe('1MB')
    expect(formatSize(GB - 1)).toBe('1GB')
  })
  it('GB가 가장 큰 단위', () => {
    expect(formatSize(2048 * GB)).toBe('2048GB')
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
