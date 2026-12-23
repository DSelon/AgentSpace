import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { ANTIGRAVITY_PERMISSION_MODES, DEFAULT_ANTIGRAVITY_PERMISSION, PROVIDERS, defaultPermissionOf, permissionModesOf } from '../../shared/providers'
import { hasAgySession, transferAgySession } from '../sessionTransfer'
import { Store } from '../store'

describe('Antigravity 저장·권한·세션 이전', () => {
  it('antigravity 키가 없는 예전 저장 파일도 정상으로 읽는다', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'st-agy-'))
    const file = path.join(dir, 's.json')
    fs.writeFileSync(file, JSON.stringify({ settings: {}, accounts: [], projects: ['p'], agents: { p: [{ id: 'a', name: 'n', items: [] }] }, logs: {}, marks: {} }))
    const s = new Store(file)
    expect(s.data.antigravityAccounts).toEqual([])
    expect(s.data.activeAntigravityAccountId).toBeUndefined()
    expect(s.data.agents['p'][0].provider).toBe('claude')
  })

  it('제공자 3개, 권한 모드 기본값이 목록에 있고 승인 무시는 없다', () => {
    expect(PROVIDERS).toEqual(['claude', 'codex', 'antigravity'])
    expect(permissionModesOf('antigravity')).toBe(ANTIGRAVITY_PERMISSION_MODES)
    expect(ANTIGRAVITY_PERMISSION_MODES.some((m) => m.id === DEFAULT_ANTIGRAVITY_PERMISSION)).toBe(true)
    expect(defaultPermissionOf('antigravity')).toBe('default')
    expect(ANTIGRAVITY_PERMISSION_MODES.map((m) => String(m.id))).not.toContain('dangerously-skip-permissions')
  })

  it('세션 기록은 해당 세션 id 항목만 새 계정 폴더로 복사한다', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tr-agy-'))
    const store = (home: string, sub: string, name: string): string => path.join(home, '.gemini', 'antigravity-cli', sub, name)
    const from = path.join(root, 'a')
    const to = path.join(root, 'b')
    fs.mkdirSync(path.dirname(store(from, 'conversations', 'x')), { recursive: true })
    fs.writeFileSync(store(from, 'conversations', 's1.pb'), 'c')
    fs.writeFileSync(store(from, 'conversations', 's2.pb'), 'other')
    fs.mkdirSync(store(from, 'brain', 's1'), { recursive: true })
    fs.writeFileSync(path.join(store(from, 'brain', 's1'), 'f.md'), 'b')
    expect(hasAgySession('s1', from)).toBe(true)
    expect(hasAgySession('s1', to)).toBe(false)
    expect(transferAgySession('s1', from, to)).toBe(true)
    expect(fs.readFileSync(store(to, 'conversations', 's1.pb'), 'utf-8')).toBe('c')
    expect(fs.readFileSync(path.join(store(to, 'brain', 's1'), 'f.md'), 'utf-8')).toBe('b')
    expect(fs.existsSync(store(to, 'conversations', 's2.pb'))).toBe(false)
    expect(transferAgySession('nope', from, to)).toBe(false)
  })
})
