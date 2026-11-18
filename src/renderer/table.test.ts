import { describe, expect, it } from 'vitest'
import { isKeyColumn, KEY_COLUMN_MAX } from './table'

describe('isKeyColumn', () => {
  it('첫 열이 모두 짧으면 true', () => {
    expect(isKeyColumn(['항목', '버그 수정 방식', '중요도 비례 배치'])).toBe(true)
  })
  it('기준 글자 수까지는 true, 넘으면 false(한글은 글자 단위로 센다)', () => {
    expect(isKeyColumn(['가'.repeat(KEY_COLUMN_MAX)])).toBe(true)
    expect(isKeyColumn(['가'.repeat(KEY_COLUMN_MAX + 1)])).toBe(false)
  })
  it('긴 셀이 하나라도 있으면 false', () => {
    expect(isKeyColumn(['설명', '첫 열에 긴 문장이 들어가는 경우입니다.'])).toBe(false)
  })
  it('앞뒤 공백은 세지 않는다', () => {
    expect(isKeyColumn(['  a  '.padEnd(KEY_COLUMN_MAX + 4)])).toBe(true)
  })
})
