import { describe, expect, it } from 'vitest'
import { CODEX_PERMISSION_MODES, PERMISSION_MODES } from './providers'

describe('권한 모드 드롭다운 설명', () => {
  it('Codex 설명은 Claude 설명 중 가장 긴 것보다 길지 않아 드롭다운 폭(한 줄)을 넘지 않는다', () => {
    const max = Math.max(...PERMISSION_MODES.map((m) => m.desc.length))
    for (const m of CODEX_PERMISSION_MODES) expect(m.desc.length, m.id).toBeLessThanOrEqual(max)
  })
})
