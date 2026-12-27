import { describe, expect, it } from 'vitest'
import { promptSender } from './promptSender'

describe('promptSender', () => {
  it('상위 서브에이전트는 설명이 아니라 type 이름을 쓴다', () => {
    expect(promptSender({ type: 'planner', description: '피드백 4건 계획 수립' }, '메인 세션')).toBe('planner')
  })
  it('type이 없으면 설명, 상위가 없으면 에이전트 이름', () => {
    expect(promptSender({ description: '조사' }, '메인 세션')).toBe('조사')
    expect(promptSender(undefined, '메인 세션')).toBe('메인 세션')
    expect(promptSender({}, '메인 세션')).toBe('메인 세션')
  })
})
