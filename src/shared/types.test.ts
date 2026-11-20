import { describe, expect, it } from 'vitest'
import { DEFAULT_PERMISSION, PERMISSION_MODES } from './types'

describe('PERMISSION_MODES', () => {
  it('4개 항목이 자동/수동/편집 자동 수락/계획 순서이고 권한 무시는 없다', () => {
    expect(PERMISSION_MODES.map((p) => p.label)).toEqual(['자동', '수동', '편집 자동 수락', '계획'])
    expect(PERMISSION_MODES.map((p) => p.id)).toEqual(['auto', 'default', 'acceptEdits', 'plan'])
    expect(PERMISSION_MODES.map((p) => String(p.id))).not.toContain('bypassPermissions')
  })
  it('기본값은 자동이고 목록에 있다', () => {
    expect(DEFAULT_PERMISSION).toBe('auto')
    expect(PERMISSION_MODES.some((p) => p.id === DEFAULT_PERMISSION)).toBe(true)
  })
})
