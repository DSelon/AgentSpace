import { describe, expect, it } from 'vitest'
import { planTranscript } from './transcript'

const ids = ['A', 'B', 'C']
const hasOnly = (...owners: string[]) => (id: string) => owners.includes(id)

describe('planTranscript', () => {
  it('마지막 사용 계정에 있으면 대상에 옛 사본이 있어도 거기서 복사', () => {
    expect(planTranscript({ targetId: 'A', lastUsedId: 'B', accountIds: ids, has: hasOnly('A', 'B') })).toEqual({ type: 'copy', fromId: 'B' })
  })
  it('같은 계정을 계속 쓰면 준비 완료', () => {
    expect(planTranscript({ targetId: 'A', lastUsedId: 'A', accountIds: ids, has: hasOnly('A') })).toEqual({ type: 'ready' })
  })
  it('수동 전환 후: 마지막 사용 기록이 없어도 다른 계정에서 찾아 복사', () => {
    expect(planTranscript({ targetId: 'B', accountIds: ids, has: hasOnly('A') })).toEqual({ type: 'copy', fromId: 'A' })
  })
  it('대상에 이미 있고 마지막 사용 기록이 없으면 준비 완료', () => {
    expect(planTranscript({ targetId: 'B', accountIds: ids, has: hasOnly('B') })).toEqual({ type: 'ready' })
  })
  it('마지막 사용 계정에 파일이 없으면 대상 → 다른 계정 순으로', () => {
    expect(planTranscript({ targetId: 'B', lastUsedId: 'A', accountIds: ids, has: hasOnly('B') })).toEqual({ type: 'ready' })
    expect(planTranscript({ targetId: 'B', lastUsedId: 'A', accountIds: ids, has: hasOnly('C') })).toEqual({ type: 'copy', fromId: 'C' })
  })
  it('어디에도 없으면 missing', () => {
    expect(planTranscript({ targetId: 'B', lastUsedId: 'A', accountIds: ids, has: hasOnly() })).toEqual({ type: 'missing' })
  })
  it('삭제된 계정이 마지막 사용 계정이어도 안전', () => {
    expect(planTranscript({ targetId: 'B', lastUsedId: 'Z', accountIds: ids, has: hasOnly('Z') })).toEqual({ type: 'missing' })
  })
})
