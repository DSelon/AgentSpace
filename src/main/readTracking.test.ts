import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { coalesce } from '../core/coalesce'
import type { FileMark } from '../shared/types'
import { FileService } from './fileService'
import type { Store } from './store'
import { buildToolHooks } from './toolHooks'

/**
 * 사용자 재현: 에이전트가 상대경로 'HANDOFF.md'를 Read했는데 파일 디렉토리 '작업 중' 열에 안 뜬다.
 * Agent SDK가 훅에 주는 입력 형태(cwd=프로젝트 루트, tool_use_id 포함)로 훅을 호출하고,
 * main/index.ts와 같은 방식(80ms 병합 후 snapshot 생성)으로 렌더러가 받는 marks를 수집한다.
 */
describe('Read가 파일 디렉토리 작업 중 열에 표시된다', () => {
  let project: string
  let service: FileService
  let received: Record<string, FileMark>[]
  const agent = { id: 'a1', name: '에이전트 1' }

  beforeEach(() => {
    vi.useFakeTimers()
    project = fs.mkdtempSync(path.join(os.tmpdir(), 'agentspace-read-'))
    fs.writeFileSync(path.join(project, 'HANDOFF.md'), '# handoff')
    received = []
    const store = { data: { marks: {} }, addLog: vi.fn() }
    const pushSnapshot = coalesce(() => received.push(service.marks(project)), 80)
    service = new FileService(store as unknown as Store, { onSnapshotChange: pushSnapshot, onFilesChange: () => {}, runningAgentNames: () => [] })
  })

  afterEach(() => {
    vi.useRealTimers()
    fs.rmSync(project, { recursive: true, force: true })
  })

  const hookInput = (event: 'PreToolUse' | 'PostToolUse', filePath: string) => ({
    session_id: 's1',
    transcript_path: path.join(project, '.t.jsonl'),
    cwd: project,
    hook_event_name: event,
    tool_name: 'Read',
    tool_input: { file_path: filePath },
    tool_use_id: 'toolu_01',
    ...(event === 'PostToolUse' ? { tool_response: { type: 'text' } } : {})
  })

  async function readImmediately(filePath: string): Promise<void> {
    const hooks = buildToolHooks(service, project, agent)
    const signal = new AbortController().signal
    // 실제 Read는 수 ms 안에 끝나므로 Pre 직후 Post가 이어진다.
    await hooks.PreToolUse![0].hooks[0](hookInput('PreToolUse', filePath) as never, 'toolu_01', { signal })
    await hooks.PostToolUse![0].hooks[0](hookInput('PostToolUse', filePath) as never, 'toolu_01', { signal })
  }

  const shownWorkers = (rel: string): string[][] => received.filter((m) => m[rel]?.workers.length).map((m) => m[rel].workers)

  it('상대경로 HANDOFF.md', async () => {
    await readImmediately('HANDOFF.md')
    await vi.advanceTimersByTimeAsync(5000)
    expect(shownWorkers('HANDOFF.md')).toEqual([['에이전트 1']])
    expect(received.at(-1)!['HANDOFF.md'].workers).toEqual([]) // 일정 시간 뒤에는 해제(마지막 작업자만 남음)
  })

  it('PreToolUse 입력의 effort.level을 에이전트 effort로 알린다(서브에이전트 호출은 제외)', async () => {
    const seen: string[] = []
    const subSeen: string[] = []
    const hooks = buildToolHooks(service, project, agent, (l) => seen.push(l), (id, l) => subSeen.push(`${id}:${l}`))
    const signal = new AbortController().signal
    const base = hookInput('PreToolUse', 'HANDOFF.md')
    await hooks.PreToolUse![0].hooks[0]({ ...base, effort: { level: 'high' } } as never, 'toolu_01', { signal })
    await hooks.PreToolUse![0].hooks[0]({ ...base, tool_use_id: 'toolu_02', agent_id: 'sub', effort: { level: 'low' } } as never, 'toolu_02', { signal })
    expect(seen).toEqual(['high'])
    expect(subSeen).toEqual(['sub:low'])
  })

  it('절대 경로(Windows 역슬래시)도 같은 키로 표시', async () => {
    await readImmediately(path.join(project, 'HANDOFF.md'))
    await vi.advanceTimersByTimeAsync(5000)
    expect(shownWorkers('HANDOFF.md').length).toBe(1)
  })

  it.skipIf(process.platform !== 'win32')('대소문자가 다른 경로(handoff.md, 소문자 드라이브)도 트리의 실제 이름 키로 표시', async () => {
    await readImmediately('handoff.md')
    await vi.advanceTimersByTimeAsync(5000)
    expect(shownWorkers('HANDOFF.md').length).toBe(1)
    expect(shownWorkers('handoff.md')).toEqual([])
  })
})
