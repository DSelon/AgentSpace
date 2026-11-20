import { describe, expect, it, vi } from 'vitest'
import { ApprovalQueue, describeInput } from './approvals'

describe('ApprovalQueue', () => {
  it('요청 생성 -> 허용 응답', async () => {
    const onChange = vi.fn()
    const q = new ApprovalQueue(onChange)
    const p = q.request('a', 'Bash', { command: 'ls' })
    expect(q.list('a')).toHaveLength(1)
    expect(q.list('a')[0]).toMatchObject({ tool: 'Bash', detail: 'command: ls', canAlways: false })
    expect(q.answer('a', q.list('a')[0].id, 'allow')).toBe(true)
    expect(await p).toMatchObject({ behavior: 'allow', updatedInput: { command: 'ls' } })
    expect(q.list('a')).toHaveLength(0)
    expect(onChange).toHaveBeenCalledTimes(2)
  })
  it('항상 허용은 suggestions를 updatedPermissions로 돌려준다', async () => {
    const q = new ApprovalQueue(() => undefined)
    const sug = [{ type: 'addRules' as const, rules: [{ toolName: 'Bash' }], behavior: 'allow' as const, destination: 'session' as const }]
    const p = q.request('a', 'Bash', {}, { suggestions: sug })
    expect(q.list('a')[0].canAlways).toBe(true)
    q.answer('a', q.list('a')[0].id, 'always')
    expect(await p).toMatchObject({ behavior: 'allow', updatedPermissions: sug })
  })
  it('거부 응답, 없는 요청은 false', async () => {
    const q = new ApprovalQueue(() => undefined)
    const p = q.request('a', 'Write', { file_path: 'x' })
    expect(q.answer('a', 'nope', 'allow')).toBe(false)
    q.answer('a', q.list('a')[0].id, 'deny')
    expect((await p).behavior).toBe('deny')
  })
  it('clear는 해당 에이전트의 요청만 모두 거부한다', async () => {
    const q = new ApprovalQueue(() => undefined)
    const p1 = q.request('a', 'Bash', {})
    const p2 = q.request('a', 'Edit', {})
    const p3 = q.request('b', 'Bash', {})
    q.clear('a')
    expect((await p1).behavior).toBe('deny')
    expect((await p2).behavior).toBe('deny')
    expect(q.list('a')).toEqual([])
    expect(q.list('b')).toHaveLength(1)
    q.clear('b')
    expect((await p3).behavior).toBe('deny')
  })
  it('abort 신호가 오면 거부하고 목록에서 뺀다', async () => {
    const q = new ApprovalQueue(() => undefined)
    const ac = new AbortController()
    const p = q.request('a', 'Bash', {}, { signal: ac.signal })
    ac.abort()
    expect((await p).behavior).toBe('deny')
    expect(q.list('a')).toEqual([])
  })
})

describe('describeInput', () => {
  it('대표 필드가 없으면 JSON, 길면 자른다', () => {
    expect(describeInput({ a: 1 })).toContain('"a": 1')
    expect(describeInput({ command: 'x'.repeat(3000) }).length).toBeLessThan(1600)
  })
})
