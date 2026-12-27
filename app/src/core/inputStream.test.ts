import { describe, expect, it } from 'vitest'
import { InputStream } from './inputStream'

describe('InputStream', () => {
  it('먼저 넣은 값과 나중에 넣은 값을 순서대로 내보낸다', async () => {
    const s = new InputStream<number>()
    s.push(1)
    const it = s[Symbol.asyncIterator]()
    expect(await it.next()).toEqual({ value: 1, done: false })
    const pending = it.next()
    s.push(2)
    expect(await pending).toEqual({ value: 2, done: false })
  })

  it('end() 하면 남은 값을 비운 뒤 끝난다', async () => {
    const s = new InputStream<number>()
    s.push(1)
    s.end()
    s.push(9)
    const got: number[] = []
    for await (const v of s) got.push(v)
    expect(got).toEqual([1])
  })

  it('대기 중에 end() 하면 반복이 끝난다', async () => {
    const s = new InputStream<number>()
    const it = s[Symbol.asyncIterator]()
    const pending = it.next()
    s.end()
    expect((await pending).done).toBe(true)
  })
})
