import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { coalesce } from '../core/coalesce'
import type { FileMark } from '../shared/types'
import { FileService } from './fileService'
import type { Store } from './store'
import { AwaitingTracker, buildToolHooks } from './toolHooks'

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
    service = new FileService(store as unknown as Store, { onSnapshotChange: pushSnapshot, onFilesChange: () => {}, runningAgents: () => [] })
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

  const shownWorkers = (rel: string): unknown[] => received.filter((m) => m[rel]?.workers.length).map((m) => m[rel].workers)

  it('상대경로 HANDOFF.md', async () => {
    await readImmediately('HANDOFF.md')
    await vi.advanceTimersByTimeAsync(5000)
    expect(shownWorkers('HANDOFF.md')).toEqual([[{ agentName: '에이전트 1', agentId: 'a1' }]])
    expect(received.at(-1)!['HANDOFF.md'].workers).toEqual([]) // 일정 시간 뒤에는 해제(마지막 작업자만 남음)
  })

  it('PreToolUse 입력에 agent_id가 있으면 서브에이전트가 작업 중인 것으로 표시한다', async () => {
    const subbed = new FileService({ data: { marks: {} }, addLog: vi.fn() } as unknown as Store, { onSnapshotChange: () => {}, onFilesChange: () => {}, runningAgents: () => [], subagentName: (a, id) => (a === 'a1' && id === 'sub1' ? 'Explore' : undefined) })
    const hooks = buildToolHooks(subbed, project, agent)
    const signal = new AbortController().signal
    await hooks.PreToolUse![0].hooks[0]({ ...hookInput('PreToolUse', 'HANDOFF.md'), agent_id: 'sub1' } as never, 'toolu_01', { signal })
    expect(subbed.marks(project)['HANDOFF.md'].workers).toEqual([{ agentName: '에이전트 1', agentId: 'a1', sub: 'Explore' }])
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

  it('대기 표시는 도구별로 관리: 병렬 도구가 서로 풀지 않고, 훅 없이 tool_result(is_error)만 와도 해제', async () => {
    const seen: boolean[] = []
    const awaiting = new AwaitingTracker((w) => seen.push(w))
    const hooks = buildToolHooks(service, project, agent, undefined, undefined, awaiting)
    const signal = new AbortController().signal
    // PermissionRequest 입력에는 tool_use_id가 없고 두 번째 인자가 실제 id
    const call = (event: 'PreToolUse' | 'PermissionRequest' | 'PostToolUse' | 'PostToolUseFailure' | 'PermissionDenied', id: string) => {
      const { tool_use_id: _omit, ...input } = hookInput('PreToolUse', 'a.txt')
      void _omit
      return hooks[event]![0].hooks[0](({ ...input, ...(event === 'PermissionRequest' ? {} : { tool_use_id: id }) }) as never, id, { signal })
    }
    // Bash 2개(승인 필요)+Read 1개 병렬: Bash는 Pre→Request 뒤 즉시 거부(tool_result is_error만 도착)
    await call('PreToolUse', 'b1'); await call('PreToolUse', 'b2'); await call('PreToolUse', 'r1')
    await call('PermissionRequest', 'b1'); await call('PermissionRequest', 'b2')
    await call('PostToolUse', 'r1') // Read 종료는 대기를 풀지 않는다
    expect(seen).toEqual([true])
    awaiting.remove('b1') // tool_result(b1, is_error)
    expect(seen).toEqual([true])
    awaiting.remove('b2')
    expect(seen).toEqual([true, false])
    // 없는/중복 id 제거와 id 없는 요청은 무시
    awaiting.remove('b2'); awaiting.add(undefined); awaiting.remove(undefined)
    expect(seen).toEqual([true, false])
    // 훅 경로(Failure·Denied)도 해제
    await call('PermissionRequest', 'x1'); await call('PostToolUseFailure', 'x1')
    await call('PermissionRequest', 'x2'); await call('PermissionDenied', 'x2')
    expect(seen).toEqual([true, false, true, false, true, false])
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
