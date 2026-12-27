import { describe, expect, it } from 'vitest'
import { DEFAULT_PERMISSION, PERMISSION_MODES } from './providers'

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

describe('제공자별 권한 모드', () => {
  it('Codex 권한 모드는 위험 전체 접근·승인 없음을 두지 않고 기본값이 목록에 있다', async () => {
    const { CODEX_PERMISSION_MODES, DEFAULT_CODEX_PERMISSION, defaultPermissionOf, permissionModesOf } = await import('./providers')
    expect(CODEX_PERMISSION_MODES.map((m) => m.id)).toEqual(['auto', 'default', 'readOnly'])
    expect(CODEX_PERMISSION_MODES.some((m) => String(m.sandbox) === 'danger-full-access' || String(m.approval) === 'never')).toBe(false)
    expect(permissionModesOf('codex').some((m) => m.id === DEFAULT_CODEX_PERMISSION)).toBe(true)
    expect(permissionModesOf('claude')).toBe(PERMISSION_MODES)
    expect(defaultPermissionOf('claude')).toBe(DEFAULT_PERMISSION)
  })
  it('자동 전환·재개 설정은 모든 제공자 공통 키 하나뿐이다(제공자별 키 없음)', async () => {
    const { DEFAULT_SETTINGS } = await import('./types')
    const keys = Object.keys(DEFAULT_SETTINGS)
    expect(keys).toEqual(expect.arrayContaining(['autoSwitch', 'autoResume', 'resumeMessage']))
    expect(keys.filter((k) => k.startsWith('codex'))).toEqual([])
  })
})
