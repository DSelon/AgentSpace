import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS } from '../shared/types'
import { ApprovalQueue } from './approvals'
import { hasCodexSession, transferCodexSession } from './sessionTransfer'
import { Store } from './store'

const tmp = (): string => fs.mkdtempSync(path.join(os.tmpdir(), 'as-store-'))

describe('Store 마이그레이션(제공자 추가 이전의 저장 파일)', () => {
  it('provider가 없는 에이전트는 claude, Codex 계정·설정은 기본값으로 채운다', () => {
    const file = path.join(tmp(), 'state.json')
    fs.writeFileSync(
      file,
      JSON.stringify({
        settings: { autoSwitch: false, autoResume: true, resumeMessage: '이어서', theme: 'dark', layout: 'horizontal', panelSizes: {} },
        accounts: [{ id: 'a', name: '계정 1', configDir: 'x' }],
        activeAccountId: 'a',
        projects: ['p'],
        agents: { p: [{ id: 'g', name: '예전', items: [] }] },
        logs: {},
        marks: {}
      })
    )
    const store = new Store(file)
    expect(store.agentsOf('p')[0].provider).toBe('claude')
    expect(store.data.codexAccounts).toEqual([])
    expect(store.data.activeCodexAccountId).toBeUndefined()
    // 기존 설정(예전 Claude 값)은 공통 값으로 그대로 유지
    expect(store.data.settings).toMatchObject({ autoSwitch: false, autoResume: true, resumeMessage: '이어서', theme: 'dark' })
    expect(store.data.accounts).toHaveLength(1)
  })

  it('제공자별이던 codex* 설정 키가 있는 옛 파일은 공통 값을 유지하고 codex* 키를 지운다', () => {
    const file = path.join(tmp(), 'state.json')
    fs.writeFileSync(
      file,
      JSON.stringify({
        settings: { autoSwitch: false, autoResume: false, resumeMessage: '클로드 이어서', codexAutoSwitch: true, codexAutoResume: true, codexResumeMessage: '코덱스 이어서', theme: 'light', layout: 'vertical', panelSizes: {} },
        accounts: [],
        projects: [],
        agents: {},
        logs: {},
        marks: {}
      })
    )
    const store = new Store(file)
    expect(store.data.settings).toMatchObject({ autoSwitch: false, autoResume: false, resumeMessage: '클로드 이어서', theme: 'light', layout: 'vertical' })
    expect(Object.keys(store.data.settings).filter((k) => k.startsWith('codex'))).toEqual([])
    store.flush()
    expect(Object.keys(JSON.parse(fs.readFileSync(file, 'utf-8')).settings).filter((k) => k.startsWith('codex'))).toEqual([])
    // 설정이 아예 없으면 기본값
    expect(new Store(path.join(tmp(), 'none.json')).data.settings).toEqual(DEFAULT_SETTINGS)
  })
})

describe('Store.addLog의 제공자 기록', () => {
  it('에이전트 이름으로 제공자를 찾아 기록에 남겨, 에이전트가 지워져도 아이콘을 보일 수 있다', () => {
    const store = new Store(path.join(tmp(), 'state.json'))
    store.agentsOf('p').push({ id: '1', name: '코덱', provider: 'codex', items: [] }, { id: '2', name: '클로드', provider: 'claude', items: [] })
    store.addLog('p', { kind: 'file_created', text: 't', agentName: '코덱' })
    store.addLog('p', { kind: 'file_created', text: 't', agentName: '클로드', sub: '서브' })
    store.addLog('p', { kind: 'account_switch', text: 't', agentName: '사용자' })
    store.agentsOf('p').splice(0)
    expect(store.data.logs['p'].map((l) => l.provider)).toEqual(['codex', 'claude', undefined])
  })
})

describe('승인 대기열의 항상 허용(Codex)', () => {
  it('canAlways면 SDK 제안이 없어도 항상 허용을 줄 수 있고 결과에 표시한다', async () => {
    const q = new ApprovalQueue(() => undefined)
    const p = q.request('a', 'Bash', { command: 'ls' }, { canAlways: true })
    const req = q.list('a')[0]
    expect(req.canAlways).toBe(true)
    q.answer('a', req.id, 'always')
    expect(await p).toMatchObject({ behavior: 'allow', updatedPermissions: [] })
    const p2 = q.request('a', 'Bash', { command: 'ls' }, { canAlways: true })
    q.answer('a', q.list('a')[0].id, 'allow')
    expect(await p2).not.toHaveProperty('updatedPermissions')
  })
  it('Claude 요청(제안 없음)은 항상 허용이 없다', () => {
    const q = new ApprovalQueue(() => undefined)
    void q.request('a', 'Bash', { command: 'ls' })
    expect(q.list('a')[0].canAlways).toBe(false)
  })
})

describe('Codex 세션 기록 옮기기(계정 전환)', () => {
  it('rollout 파일을 새 계정 폴더의 같은 위치로 복사하고, 인증 파일은 건드리지 않는다', () => {
    const from = tmp()
    const to = tmp()
    const rel = path.join('2026', '11', '28', 'rollout-2026-11-28T12-00-00-abc-123.jsonl')
    fs.mkdirSync(path.dirname(path.join(from, 'sessions', rel)), { recursive: true })
    fs.writeFileSync(path.join(from, 'sessions', rel), '{"a":1}')
    fs.writeFileSync(path.join(from, 'auth.json'), 'SECRET')
    expect(hasCodexSession('abc-123', from)).toBe(true)
    expect(hasCodexSession('abc-123', to)).toBe(false)
    expect(transferCodexSession('abc-123', from, to)).toBe(true)
    expect(fs.readFileSync(path.join(to, 'sessions', rel), 'utf8')).toBe('{"a":1}')
    expect(fs.existsSync(path.join(to, 'auth.json'))).toBe(false)
    expect(transferCodexSession('nope', from, to)).toBe(false)
  })
})
