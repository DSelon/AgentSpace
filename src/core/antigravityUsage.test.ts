import { describe, expect, it } from 'vitest'
import { agyRejectedResetsAt, isAgyLimitMessage, parseAgyEmail, parseAgyModels, usageFromAgy } from './antigravityUsage'

const NOW = Date.parse('2026-12-22T00:00:00Z')
const usageJson = (groups: unknown[]): string => JSON.stringify({ command: { name: 'usage', data: { groups } } })

describe('usageFromAgy', () => {
  it('버킷마다 한 구간: 남은 비율을 사용률로, reset_time(ISO)을 ms로 바꾼다', () => {
    const json = usageJson([{ name: 'Gemini Models', buckets: [{ id: 'gemini-weekly', name: 'Gemini Weekly', window: 'weekly', remaining_fraction: 0.75, reset_time: '2026-12-25T00:00:00Z' }] }])
    const u = usageFromAgy(json, NOW)!
    expect(Object.keys(u)).toEqual(['gemini-weekly'])
    expect(u['gemini-weekly']).toMatchObject({ status: 'allowed', utilizationPercent: 25, resetsAt: Date.parse('2026-12-25T00:00:00Z'), label: '주간', mins: 10080, updatedAt: NOW })
  })

  it('남은 비율이 0이면 rejected, 범위를 벗어난 값은 0~100으로 자른다', () => {
    const json = usageJson([{ name: 'Gemini Models', buckets: [{ id: 'a', window: 'weekly', remaining_fraction: 0, reset_time: '2026-12-25T00:00:00Z' }, { id: 'b', window: 'daily', remaining_fraction: 1.4 }] }])
    const u = usageFromAgy(json, NOW)!
    expect(u.a).toMatchObject({ status: 'rejected', utilizationPercent: 100 })
    expect(u.b).toMatchObject({ status: 'allowed', utilizationPercent: 0, label: '일간' })
    expect(u.b.resetsAt).toBeUndefined()
  })

  it('그룹이 둘 이상이면 라벨 앞에 그룹 이름을 붙인다', () => {
    const json = usageJson([
      { name: 'Gemini Models', buckets: [{ id: 'g', window: 'weekly', remaining_fraction: 0.5 }] },
      { name: 'Claude Models', buckets: [{ id: 'c', window: 'weekly', remaining_fraction: 0.2 }] }
    ])
    const u = usageFromAgy(json, NOW)!
    expect([u.g.label, u.c.label]).toEqual(['Gemini 주간', 'Claude 주간'])
  })

  it('초 단위 reset_time 숫자도 ms로 정규화한다', () => {
    const u = usageFromAgy(usageJson([{ name: 'G', buckets: [{ id: 'g', window: 'weekly', remaining_fraction: 0.5, reset_time: 1798000000 }] }]), NOW)!
    expect(u.g.resetsAt).toBe(1798000000 * 1000)
  })

  it('감싸는 모양이 달라도 groups를 찾고, 줄 단위 JSON에서는 groups가 있는 줄을 쓴다', () => {
    const inner = { groups: [{ name: 'G', buckets: [{ id: 'g', window: 'weekly', remaining_fraction: 0.9 }] }] }
    expect(usageFromAgy(JSON.stringify(inner), NOW)?.g.utilizationPercent).toBeCloseTo(10)
    expect(usageFromAgy('{"type":"start"}\n' + JSON.stringify({ data: inner }), NOW)?.g).toBeDefined()
  })

  it('읽을 수 없는 출력이나 버킷이 없으면 undefined', () => {
    expect(usageFromAgy('Error: Please sign in', NOW)).toBeUndefined()
    expect(usageFromAgy(usageJson([]), NOW)).toBeUndefined()
    expect(usageFromAgy(usageJson([{ name: 'G', buckets: [{ id: 'x', window: 'weekly' }] }]), NOW)).toBeUndefined()
  })
})

describe('agyRejectedResetsAt', () => {
  it('가득 찬 구간 중 가장 늦은 초기화 시각, 이미 지난 시각·여유 있는 구간은 제외', () => {
    const u = usageFromAgy(usageJson([{ name: 'G', buckets: [
      { id: 'a', window: 'weekly', remaining_fraction: 0, reset_time: '2026-12-23T00:00:00Z' },
      { id: 'b', window: 'weekly', remaining_fraction: 0, reset_time: '2026-12-24T00:00:00Z' },
      { id: 'c', window: 'weekly', remaining_fraction: 0, reset_time: '2026-12-21T00:00:00Z' },
      { id: 'd', window: 'weekly', remaining_fraction: 0.5, reset_time: '2027-01-01T00:00:00Z' }
    ] }]), NOW)
    expect(agyRejectedResetsAt(u, NOW)).toBe(Date.parse('2026-12-24T00:00:00Z'))
    expect(agyRejectedResetsAt(undefined, NOW)).toBeUndefined()
  })
})

describe('isAgyLimitMessage', () => {
  it('한도·쿼터 문구는 한도로, 그 밖의 오류는 한도가 아니다', () => {
    for (const m of ['Quota exceeded for this account', 'RESOURCE_EXHAUSTED', 'HTTP 429 Too Many Requests', 'You have exceeded your weekly usage limit']) expect(isAgyLimitMessage(m)).toBe(true)
    for (const m of ['Authentication required', 'network error', 'invalid params']) expect(isAgyLimitMessage(m)).toBe(false)
  })
})

describe('parseAgyModels', () => {
  it('"id<TAB>이름" 줄만 읽고 안내 줄·중복·색 코드는 건너뛴다', () => {
    const out = 'Fetching available models...\ngemini-helium-high\tGemini Helium (High)\n\u001b[1mclaude-x\u001b[0m\tClaude X\ngemini-helium-high\t중복\n\nsome note without tab\n'
    expect(parseAgyModels(out)).toEqual([
      { id: 'gemini-helium', name: 'Gemini Helium', efforts: ['high'], defaultEffort: 'high' },
      { id: 'claude-x', name: 'Claude X', efforts: [], defaultEffort: '' }
    ])
  })
  it('계열 단위로 묶고 강도는 low부터, 기본 강도는 먼저 나온 것', () => {
    const rows = ['high', 'xhigh', 'medium', 'low'].map((e) => `gemini-4-neon-${e}\tGemini 4 Neon (${e === 'xhigh' ? 'XHigh' : e[0].toUpperCase() + e.slice(1)})`)
    expect(parseAgyModels(rows.join('\n'))).toEqual([{ id: 'gemini-4-neon', name: 'Gemini 4 Neon', efforts: ['low', 'medium', 'high', 'xhigh'], defaultEffort: 'high' }])
  })
  it('강도가 아닌 괄호·접미사는 그대로 둔다', () => {
    expect(parseAgyModels('claude-opus-5-5-thinking\tClaude Opus 5.5 (Thinking)\ngemini-pro-orchestrator\tgemini-pro-orchestrator').map((m) => [m.id, m.name, m.efforts])).toEqual([
      ['claude-opus-5-5-thinking', 'Claude Opus 5.5 (Thinking)', []],
      ['gemini-pro-orchestrator', 'gemini-pro-orchestrator', []]
    ])
  })
  it('이름이 비면 id를 이름으로 쓴다', () => {
    expect(parseAgyModels('m1\t')).toEqual([{ id: 'm1', name: 'm1', efforts: [], defaultEffort: '' }])
  })
  it('출력이 비어 있으면 빈 목록', () => {
    expect(parseAgyModels('')).toEqual([])
  })
})

describe('parseAgyEmail', () => {
  it('Signed in as 줄에서 이메일을 읽는다', () => {
    expect(parseAgyEmail('Signed in as me@example.com (Google OAuth).\n')).toBe('me@example.com')
    expect(parseAgyEmail('Signed in as me@example.com.')).toBe('me@example.com')
  })
  it('이메일이 없으면 undefined', () => {
    expect(parseAgyEmail('Signed in with API key')).toBeUndefined()
    expect(parseAgyEmail('')).toBeUndefined()
  })
})
