import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { encodeCwd } from '../core/paths'
import { transferAgySession, transferCodexSession, transferSession } from './sessionTransfer'
import { removeSafeSync } from './safeRemove'

const dirs: string[] = []
const tmp = (): string => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'as-transfer-'))
  dirs.push(d)
  return d
}
let a: string
let b: string
beforeEach(() => {
  a = tmp()
  b = tmp()
})
afterEach(() => {
  vi.restoreAllMocks()
  for (const d of dirs.splice(0)) removeSafeSync(d)
})

/** 파일을 쓰고 수정 시각(초)을 정한다 */
function put(home: string, rel: string, text: string, time = 1000): void {
  const file = path.join(home, rel)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text)
  fs.utimesSync(file, time, time)
}
const read = (home: string, rel: string): string => fs.readFileSync(path.join(home, rel), 'utf8')
const has = (home: string, rel: string): boolean => fs.existsSync(path.join(home, rel))

describe('Claude 서브에이전트 기록 옮기기', () => {
  const project = path.resolve('some-project')
  const base = `projects/${encodeCwd(project)}`

  it('세션 폴더의 서브 기록을 함께 옮기고 다른 세션의 것은 두고 간다', () => {
    put(a, `${base}/s1.jsonl`, 'main')
    put(a, `${base}/s1/subagents/agent-x.jsonl`, 'x')
    put(a, `${base}/s1/subagents/agent-x.meta.json`, '{}')
    put(a, `${base}/s1/tool-results/r.txt`, 'r')
    put(a, `${base}/s2/subagents/agent-other.jsonl`, 'o')
    expect(transferSession(project, 's1', a, b)).toBe(true)
    expect(read(b, `${base}/s1/subagents/agent-x.jsonl`)).toBe('x')
    expect(has(b, `${base}/s1/subagents/agent-x.meta.json`)).toBe(true)
    expect(has(b, `${base}/s1/tool-results/r.txt`)).toBe(true)
    expect(has(b, `${base}/s2`)).toBe(false)
  })

  it('A→B→A: 대상에만 있는 기록은 두고, 더 새로운 내용을 남기며, 바뀌지 않은 파일은 다시 쓰지 않는다', () => {
    const sub = (name: string): string => `${base}/s1/subagents/agent-${name}.jsonl`
    put(a, `${base}/s1.jsonl`, 'main')
    put(a, sub('same'), 'same', 1000)
    put(a, sub('grown'), 'old', 1000)
    put(a, sub('onlyA'), 'onlyA')
    put(a, sub('newerA'), 'newer', 3000)
    transferSession(project, 's1', a, b)
    put(b, sub('grown'), 'old+more', 2000)
    put(b, sub('onlyB'), 'onlyB')
    put(b, sub('newerA'), 'stale', 2000)
    fs.rmSync(path.join(b, sub('onlyA')))
    put(b, `${base}/s1.jsonl`, 'main2')
    const copy = vi.spyOn(fs, 'cpSync')
    expect(transferSession(project, 's1', b, a)).toBe(true)
    expect(read(a, `${base}/s1.jsonl`)).toBe('main2')
    expect(read(a, sub('grown'))).toBe('old+more')
    expect(read(a, sub('onlyA'))).toBe('onlyA')
    expect(read(a, sub('onlyB'))).toBe('onlyB')
    expect(read(a, sub('newerA'))).toBe('newer')
    // 수정 시각을 보존해 복사했으므로 그대로인 파일은 걸러진다
    const filter = copy.mock.calls[0]![2]!.filter!
    expect(filter(path.join(b, sub('same')), path.join(a, sub('same')))).toBe(false)
  })

  it('서브 기록을 복사하지 못해도 본 기록은 옮기고 false로 알린다', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    put(a, `${base}/s1.jsonl`, 'main')
    put(a, `${base}/s1/subagents/agent-x.jsonl`, 'x')
    put(b, `${base}/s1`, '폴더 자리를 막은 파일')
    expect(transferSession(project, 's1', a, b)).toBe(false)
    expect(read(b, `${base}/s1.jsonl`)).toBe('main')
    expect(console.error).toHaveBeenCalled()
  })
})

describe('Codex 서브에이전트 기록 옮기기', () => {
  const rel = (id: string): string => `sessions/2026/12/26/rollout-2026-12-26T00-00-00-${id}.jsonl`
  const meta = (id: string, payload: object = {}): string =>
    `${JSON.stringify({ type: 'session_meta', payload: { id, base_instructions: 'x'.repeat(100_000), ...payload } })}\n{"type":"event"}\n`

  it('부모 → 자식을 따라 중첩까지 옮기고 다른 thread의 것은 두고 간다', () => {
    put(a, rel('main'), meta('main'))
    put(a, rel('child'), meta('child', { source: { subagent: { thread_spawn: { parent_thread_id: 'main' } } } }))
    put(a, rel('grand'), meta('grand', { parent_thread_id: 'child' }))
    put(a, rel('other'), meta('other'))
    put(a, rel('otherchild'), meta('otherchild', { parent_thread_id: 'other' }))
    put(a, 'sessions/2026/12/26/broken.jsonl', '{')
    put(a, 'auth.json', 'SECRET')
    expect(transferCodexSession('main', a, b)).toBe(true)
    expect(has(b, rel('child'))).toBe(true)
    expect(read(b, rel('grand'))).toBe(read(a, rel('grand')))
    expect(has(b, rel('other'))).toBe(false)
    expect(has(b, rel('otherchild'))).toBe(false)
    expect(has(b, 'auth.json')).toBe(false)
  })

  it('대상의 더 새로운 서브 기록은 덮어쓰지 않는다', () => {
    put(a, rel('main'), meta('main'))
    put(a, rel('child'), meta('child', { parent_thread_id: 'main' }), 1000)
    put(b, rel('child'), 'newer', 2000)
    transferCodexSession('main', a, b)
    expect(read(b, rel('child'))).toBe('newer')
  })

  it('서브 기록 복사에 실패하면 본 기록은 옮기고 false', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    put(a, rel('main'), meta('main'))
    put(a, rel('child'), meta('child', { parent_thread_id: 'main' }), 4_000_000_000) // 막은 폴더보다 새롭게
    fs.mkdirSync(path.join(b, rel('child')), { recursive: true })
    expect(transferCodexSession('main', a, b)).toBe(false)
    expect(has(b, rel('main'))).toBe(true)
  })
})

describe('Antigravity 서브에이전트 기록 옮기기', () => {
  const at = '.gemini/antigravity-cli'
  const db = (id: string, ext = ''): string => `${at}/conversations/${id}.db${ext}`
  const childOf = (parent: string, child: string): string => `${at}/brain/${parent}/.system_generated/subagents/${child}.json`
  const session = (home: string): void => {
    for (const id of ['main', 'child', 'grand', 'other']) {
      put(home, db(id), id)
      put(home, `${at}/brain/${id}/.system_generated/logs/transcript.jsonl`, id)
    }
    put(home, childOf('main', 'child'), '{}')
    put(home, childOf('child', 'grand'), '{}')
  }

  it('brain의 자식 목록을 따라 중첩까지 옮기고 다른 대화는 두고 간다', () => {
    session(a)
    expect(transferAgySession('main', a, b)).toBe(true)
    for (const id of ['child', 'grand']) {
      expect(read(b, db(id))).toBe(id)
      expect(has(b, `${at}/brain/${id}/.system_generated/logs/transcript.jsonl`)).toBe(true)
    }
    expect(has(b, db('other'))).toBe(false)
    expect(has(b, `${at}/brain/other`)).toBe(false)
  })

  it('db와 wal은 묶음으로 바꾼다: 새로운 원본이면 대상의 남은 wal을 지우고, 대상이 더 새로우면 둔다', () => {
    session(a)
    put(a, db('child'), 'child-new', 3000)
    put(b, db('child'), 'child-old', 2000)
    put(b, db('child', '-wal'), 'stale', 2000)
    put(b, db('grand'), 'grand-old', 500)
    put(b, db('grand', '-wal'), 'grand-wal', 2000)
    put(b, db('main', '-wal'), 'stale', 2000)
    put(b, `${at}/brain/child/only-b.txt`, 'keep')
    expect(transferAgySession('main', a, b)).toBe(true)
    expect(read(b, db('child'))).toBe('child-new')
    expect(has(b, db('child', '-wal'))).toBe(false)
    expect(read(b, db('grand'))).toBe('grand-old')
    expect(read(b, db('grand', '-wal'))).toBe('grand-wal')
    expect(has(b, db('main', '-wal'))).toBe(false)
    expect(has(b, `${at}/brain/child/only-b.txt`)).toBe(true)
  })

  it('서브 기록 복사에 실패하면 본 기록은 옮기고 false', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    session(a)
    put(b, `${at}/brain/child`, '폴더 자리를 막은 파일')
    expect(transferAgySession('main', a, b)).toBe(false)
    expect(read(b, db('main'))).toBe('main')
  })
})
