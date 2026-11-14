import { describe, expect, it } from 'vitest'
import { decideOnLimit, decideOnWake } from './limitFlow'

const now = 1000

describe('decideOnLimit', () => {
  it('자동 전환 켜짐 + 가용 계정 있음 → 전환', () => {
    const accounts = [{ id: 'A', limitedUntil: 5000 }, { id: 'B' }]
    expect(decideOnLimit({ accounts, limitedId: 'A', now, autoSwitch: true })).toEqual({ type: 'switch', toId: 'B' })
  })
  it('모든 계정 소진 → 가장 빠른 초기화까지 대기', () => {
    const accounts = [{ id: 'A', limitedUntil: 5000 }, { id: 'B', limitedUntil: 3000 }]
    expect(decideOnLimit({ accounts, limitedId: 'A', now, autoSwitch: true })).toEqual({ type: 'wait', until: 3000 })
  })
  it('자동 전환 꺼짐 → 해당 계정 초기화까지 대기(다른 계정이 가용이어도)', () => {
    const accounts = [{ id: 'A', limitedUntil: 5000 }, { id: 'B' }]
    expect(decideOnLimit({ accounts, limitedId: 'A', now, autoSwitch: false })).toEqual({ type: 'wait', until: 5000 })
  })
  it('계정 1개뿐이면 그 계정 초기화까지 대기', () => {
    expect(decideOnLimit({ accounts: [{ id: 'A', limitedUntil: 5000 }], limitedId: 'A', now, autoSwitch: true })).toEqual({ type: 'wait', until: 5000 })
  })
  it('한도 정보가 없으면 stop', () => {
    expect(decideOnLimit({ accounts: [{ id: 'A' }], limitedId: 'A', now, autoSwitch: true })).toEqual({ type: 'stop' })
  })
})

describe('decideOnWake', () => {
  it('현재 계정이 풀렸으면 그대로 사용', () => {
    const accounts = [{ id: 'A', limitedUntil: 900 }, { id: 'B' }]
    expect(decideOnWake({ accounts, currentId: 'A', now, autoSwitch: true })).toEqual({ type: 'use', accountId: 'A' })
  })
  it('현재 계정이 아직 한도이고 자동 전환이면 다음 가용 계정', () => {
    const accounts = [{ id: 'A', limitedUntil: 5000 }, { id: 'B' }]
    expect(decideOnWake({ accounts, currentId: 'A', now, autoSwitch: true })).toEqual({ type: 'use', accountId: 'B' })
  })
  it('아직 모두 한도면 다시 대기', () => {
    const accounts = [{ id: 'A', limitedUntil: 5000 }, { id: 'B', limitedUntil: 4000 }]
    expect(decideOnWake({ accounts, currentId: 'A', now, autoSwitch: true })).toEqual({ type: 'wait', until: 4000 })
  })
  it('자동 전환 꺼짐이면 현재 계정만 기다림', () => {
    const accounts = [{ id: 'A', limitedUntil: 5000 }, { id: 'B' }]
    expect(decideOnWake({ accounts, currentId: 'A', now, autoSwitch: false })).toEqual({ type: 'wait', until: 5000 })
  })
  it('계정이 없으면 stop', () => {
    expect(decideOnWake({ accounts: [], currentId: undefined, now, autoSwitch: true })).toEqual({ type: 'stop' })
  })
})
