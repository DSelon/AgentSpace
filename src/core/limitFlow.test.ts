import { describe, expect, it } from 'vitest'
import { decideOnLimit } from './limitFlow'

const now = 1000
const base = { now, autoSwitch: true }

describe('decideOnLimit', () => {
  it('자동 전환 켜짐 → 번호순 다음 계정으로 전환', () => {
    const accounts = [{ id: 'A', limitedUntil: 5000 }, { id: 'B' }, { id: 'C' }]
    expect(decideOnLimit({ ...base, accounts, limitedId: 'A' })).toEqual({ type: 'switch', toId: 'B' })
  })
  it('다음 계정이 한도여도 전환한다', () => {
    const accounts = [{ id: 'A', limitedUntil: 5000 }, { id: 'B', limitedUntil: 3000 }]
    expect(decideOnLimit({ ...base, accounts, limitedId: 'A' })).toEqual({ type: 'switch', toId: 'B' })
  })
  it('마지막 계정이면 처음으로 돌아간다', () => {
    const accounts = [{ id: 'A' }, { id: 'B' }, { id: 'C', limitedUntil: 5000 }]
    expect(decideOnLimit({ ...base, accounts, limitedId: 'C' })).toEqual({ type: 'switch', toId: 'A' })
  })
  it('자동 전환 꺼짐 → 해당 계정 초기화까지 대기', () => {
    const accounts = [{ id: 'A', limitedUntil: 5000 }, { id: 'B' }]
    expect(decideOnLimit({ ...base, autoSwitch: false, accounts, limitedId: 'A' })).toEqual({ type: 'wait', until: 5000 })
  })
  it('계정 1개뿐이면 전환 없이 대기', () => {
    expect(decideOnLimit({ ...base, accounts: [{ id: 'A', limitedUntil: 5000 }], limitedId: 'A' })).toEqual({ type: 'wait', until: 5000 })
  })
  it('한도 정보가 없으면 stop', () => {
    expect(decideOnLimit({ ...base, autoSwitch: false, accounts: [{ id: 'A' }], limitedId: 'A' })).toEqual({ type: 'stop' })
  })
})
