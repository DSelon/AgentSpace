import { describe, expect, it } from 'vitest'
import { closesOnBackdrop, opensOnKey } from './imageLightbox'

describe('closesOnBackdrop', () => {
  const bd = {}
  it('배경에서 누르고 배경에서 떼면 닫는다', () => expect(closesOnBackdrop(true, bd, bd)).toBe(true))
  it('안쪽에서 누르고 배경에서 떼면(드래그) 닫지 않는다', () => expect(closesOnBackdrop(false, bd, bd)).toBe(false))
  it('안쪽 클릭은 닫지 않는다', () => expect(closesOnBackdrop(true, {}, bd)).toBe(false))
})

describe('opensOnKey', () => {
  it('Enter와 Space만 연다', () => {
    expect(opensOnKey('Enter')).toBe(true)
    expect(opensOnKey(' ')).toBe(true)
    expect(opensOnKey('a')).toBe(false)
    expect(opensOnKey('Tab')).toBe(false)
  })
})
