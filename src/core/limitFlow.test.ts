import { describe, expect, it } from 'vitest'
import { decideOnLimit } from './limitFlow'

const now = 1000
const base = { now, autoSwitch: true, switchedOnce: false }

describe('decideOnLimit', () => {
  it('자동 전환 켜짐 + 가용 계정 있음 → 전환', () => {
    const accounts = [{ id: 'A', limitedUntil: 5000 }, { id: 'B' }]
    expect(decideOnLimit({ ...base, accounts, limitedId: 'A' })).toEqual({ type: 'switch', toId: 'B' })
  })
  it('이미 한 번 전환했으면 가용 계정이 있어도 해당 계정 초기화까지 대기', () => {
    const accounts = [{ id: 'B', limitedUntil: 5000 }, { id: 'C' }]
    expect(decideOnLimit({ ...base, switchedOnce: true, accounts, limitedId: 'B' })).toEqual({ type: 'wait', until: 5000 })
  })
  it('가용 계정이 없으면 해당 계정 초기화까지 대기', () => {
    const accounts = [{ id: 'A', limitedUntil: 5000 }, { id: 'B', limitedUntil: 3000 }]
    expect(decideOnLimit({ ...base, accounts, limitedId: 'A' })).toEqual({ type: 'wait', until: 5000 })
  })
  it('자동 전환 꺼짐 → 해당 계정 초기화까지 대기(다른 계정이 가용이어도)', () => {
    const accounts = [{ id: 'A', limitedUntil: 5000 }, { id: 'B' }]
    expect(decideOnLimit({ ...base, autoSwitch: false, accounts, limitedId: 'A' })).toEqual({ type: 'wait', until: 5000 })
  })
  it('계정 1개뿐이면 그 계정 초기화까지 대기', () => {
    expect(decideOnLimit({ ...base, accounts: [{ id: 'A', limitedUntil: 5000 }], limitedId: 'A' })).toEqual({ type: 'wait', until: 5000 })
  })
  it('한도 정보가 없으면 stop', () => {
    expect(decideOnLimit({ ...base, accounts: [{ id: 'A' }], limitedId: 'A' })).toEqual({ type: 'stop' })
  })
})
