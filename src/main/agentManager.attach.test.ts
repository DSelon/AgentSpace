import { describe, expect, it } from 'vitest'
import { fakeSession } from './testing/fakeSession'

describe('이미지 첨부 저장', () => {
  it('큰 사본이 있으면 말풍선 축소본과 같은 순서로 fullImages에 저장한다(없는 칸은 빈 문자열)', () => {
    const { mgr, agent } = fakeSession({ project: 'p', agent: { id: 'a1' } })
    mgr.send('a1', '사진', [
      { name: 'a.png', mime: 'image/png', data: 'AA', thumb: 'data:t0', full: 'data:f0' },
      { name: 'b.png', mime: 'image/png', data: 'BB', thumb: 'data:t1' }
    ])
    const item = agent.items[0]
    expect(item.images).toEqual(['data:t0', 'data:t1'])
    expect(item.fullImages).toEqual(['data:f0', ''])
  })

  it('큰 사본이 하나도 없으면(작은 이미지) fullImages를 만들지 않는다', () => {
    const { mgr, agent } = fakeSession({ project: 'p', agent: { id: 'a1' } })
    mgr.send('a1', '사진', [{ name: 'a.png', mime: 'image/png', data: 'AA', thumb: 'data:t0' }])
    expect(agent.items[0].images).toEqual(['data:t0'])
    expect(agent.items[0].fullImages).toBeUndefined()
  })
})
