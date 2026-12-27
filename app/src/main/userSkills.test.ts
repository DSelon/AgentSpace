import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CodexAccountService } from './codex/accountService'
import { AccountService } from './accountService'
import { AntigravityAccountService } from './antigravity/accountService'
import { syncAccountSkills, syncUserSkills } from './userSkills'

let base: string
let home: string
let accounts: string
let cfg: string
const user = (...p: string[]): string => path.join(home, '.claude', 'skills', ...p)
const acc = (...p: string[]): string => path.join(cfg, 'skills', ...p)

beforeEach(() => {
  fs.mkdirSync(path.join(process.cwd(), '.scratch'), { recursive: true })
  base = fs.mkdtempSync(path.join(process.cwd(), '.scratch', 'us-'))
  home = path.join(base, 'home')
  accounts = path.join(base, 'accounts')
  cfg = path.join(accounts, 'a1')
  fs.mkdirSync(user('graphify'), { recursive: true })
  fs.writeFileSync(user('graphify', 'SKILL.md'), 'v1')
  fs.mkdirSync(cfg, { recursive: true })
})
afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(base, { recursive: true, force: true })
})

describe('syncAccountSkills', () => {
  it('사용자 스킬 폴더를 계정 skills에 연결한다', () => {
    syncAccountSkills(cfg, '.claude', home)
    expect(fs.lstatSync(acc('graphify')).isSymbolicLink()).toBe(true)
    expect(fs.readFileSync(acc('graphify', 'SKILL.md'), 'utf8')).toBe('v1')
  })

  it('나중에 생긴 스킬도 다음 호출에 반영되고 여러 번 불러도 같다', () => {
    syncAccountSkills(cfg, '.claude', home)
    fs.mkdirSync(user('new'))
    fs.writeFileSync(user('new', 'SKILL.md'), 'n')
    syncAccountSkills(cfg, '.claude', home)
    syncAccountSkills(cfg, '.claude', home)
    expect(fs.readdirSync(acc()).sort()).toEqual(['graphify', 'new'])
  })

  it('계정 폴더에 같은 이름이 있으면 그쪽을 우선하고 synced·.trash는 건드리지 않는다', () => {
    fs.mkdirSync(acc('graphify'), { recursive: true })
    fs.writeFileSync(acc('graphify', 'SKILL.md'), 'mine')
    fs.mkdirSync(acc('synced'))
    fs.mkdirSync(acc('.trash'))
    fs.mkdirSync(user('synced'))
    syncAccountSkills(cfg, '.claude', home)
    expect(fs.readFileSync(acc('graphify', 'SKILL.md'), 'utf8')).toBe('mine')
    expect(fs.lstatSync(acc('synced')).isSymbolicLink()).toBe(false)
    expect(fs.existsSync(acc('.trash'))).toBe(true)
  })

  it('파일 형태 스킬은 복사하고, 갱신하며, 원본이 사라지면 복사본도 지운다', () => {
    fs.writeFileSync(user('one.md'), 'a')
    syncAccountSkills(cfg, '.claude', home)
    expect(fs.readFileSync(acc('one.md'), 'utf8')).toBe('a')
    fs.writeFileSync(user('one.md'), 'b')
    syncAccountSkills(cfg, '.claude', home)
    expect(fs.readFileSync(acc('one.md'), 'utf8')).toBe('b')
    fs.rmSync(user('one.md'))
    syncAccountSkills(cfg, '.claude', home)
    expect(fs.existsSync(acc('one.md'))).toBe(false)
  })

  it('사용자가 계정 폴더에 직접 둔 것은 원본이 없어도 지우지 않는다', () => {
    fs.mkdirSync(acc('mine'), { recursive: true })
    syncAccountSkills(cfg, '.claude', home)
    expect(fs.existsSync(acc('mine'))).toBe(true)
  })

  it('사용자 폴더가 없거나 계정 폴더가 아직 없어도 예외 없이 아무것도 만들지 않는다', () => {
    syncAccountSkills(path.join(accounts, 'none'), '.claude', home)
    expect(fs.existsSync(path.join(accounts, 'none'))).toBe(false)
    expect(() => syncAccountSkills(cfg, '.codex', home)).not.toThrow()
  })

  it('원본이 사라진 연결은 연결만 지운다', () => {
    syncAccountSkills(cfg, '.claude', home)
    fs.rmSync(user('graphify'), { recursive: true })
    syncAccountSkills(cfg, '.claude', home)
    expect(fs.existsSync(acc('graphify'))).toBe(false)
  })
})

describe('복사 폴백', () => {
  it('junction 생성이 실패하면 폴더를 복사하고, 갱신·원본 삭제를 따라간다', () => {
    vi.spyOn(fs, 'symlinkSync').mockImplementation(() => {
      throw new Error('EPERM')
    })
    syncAccountSkills(cfg, '.claude', home)
    expect(fs.lstatSync(acc('graphify')).isSymbolicLink()).toBe(false)
    expect(fs.readFileSync(acc('graphify', 'SKILL.md'), 'utf8')).toBe('v1')
    fs.writeFileSync(user('graphify', 'SKILL.md'), 'v2')
    syncAccountSkills(cfg, '.claude', home)
    expect(fs.readFileSync(acc('graphify', 'SKILL.md'), 'utf8')).toBe('v2')
    fs.rmSync(user('graphify'), { recursive: true })
    syncAccountSkills(cfg, '.claude', home)
    expect(fs.existsSync(acc('graphify'))).toBe(false)
    vi.restoreAllMocks()
  })
})

describe('계정 삭제', () => {
  it('연결된 스킬의 원본을 지우지 않는다', () => {
    syncAccountSkills(cfg, '.claude', home)
    const store = { data: { accounts: [{ id: 'a1', name: 'a', configDir: cfg }], activeAccountId: 'a1' }, save: () => undefined }
    new AccountService(store as never, accounts, 'claude', home).remove('a1')
    expect(fs.existsSync(cfg)).toBe(false)
    expect(fs.readFileSync(user('graphify', 'SKILL.md'), 'utf8')).toBe('v1')
  })
})

describe('envFor', () => {
  it('Claude 계정 envFor가 사용자 스킬을 연결한다', () => {
    const store = { data: { accounts: [], activeAccountId: undefined }, save: () => undefined }
    new AccountService(store as never, accounts, 'claude', home).envFor({ id: 'a1', name: 'a', configDir: cfg } as never)
    expect(fs.existsSync(acc('graphify', 'SKILL.md'))).toBe(true)
  })

  it('컨텍스트 창 기본값(1M)은 Claude에만 넣고, 사용자가 정한 환경변수는 그대로 둔다', () => {
    const store = { data: { accounts: [], activeAccountId: undefined }, save: () => undefined }
    const account = { id: 'a1', name: 'a', configDir: cfg } as never
    const claude = new AccountService(store as never, accounts, 'claude', home)
    const codex = new CodexAccountService(store as never, accounts, { openUrl: () => undefined }, home)
    const agy = new AntigravityAccountService(store as never, accounts, { realHome: home, resolve: () => undefined })
    const key = 'CLAUDE_CODE_AUTO_COMPACT_WINDOW'
    vi.stubEnv(key, undefined)
    try {
      expect([claude, codex, agy].map((s) => s.envFor(account)[key])).toEqual(['1000000', undefined, undefined])
      vi.stubEnv(key, '300000')
      expect(claude.envFor(account)[key]).toBe('300000')
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('Codex 계정 envFor는 ~/.codex/skills를 CODEX_HOME/skills에 연결하고 .system은 건드리지 않는다', () => {
    const cx = path.join(home, '.codex', 'skills')
    fs.mkdirSync(path.join(cx, 'cs'), { recursive: true })
    fs.mkdirSync(path.join(cx, '.system'))
    fs.mkdirSync(acc('.system'), { recursive: true })
    fs.writeFileSync(acc('.system', 'keep'), 'k')
    const store = { data: { accounts: [], activeAccountId: undefined }, save: () => undefined }
    const env = new CodexAccountService(store as never, accounts, { openUrl: () => undefined }, home).envFor({ id: 'a1', name: 'a', configDir: cfg } as never)
    expect(env.CODEX_HOME).toBe(cfg)
    expect(fs.lstatSync(acc('cs')).isSymbolicLink()).toBe(true)
    expect(fs.readdirSync(acc('.system'))).toEqual(['keep'])
  })
})
