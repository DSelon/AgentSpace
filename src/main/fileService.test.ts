import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FileService } from './fileService'
import type { Store } from './store'

describe('FileService 도구 호출 추적', () => {
  let project: string
  let store: { data: { marks: Record<string, Record<string, unknown>> }; addLog: ReturnType<typeof vi.fn> }
  let onSnapshotChange: () => void
  let onFilesChange: () => void
  let service: FileService
  const A = { id: 'a', name: 'A' }
  const B = { id: 'b', name: 'B' }

  beforeEach(() => {
    vi.useFakeTimers()
    project = fs.mkdtempSync(path.join(os.tmpdir(), 'agentspace-fs-'))
    fs.writeFileSync(path.join(project, 'a.txt'), 'x')
    fs.mkdirSync(path.join(project, 'src'))
    store = { data: { marks: {} }, addLog: vi.fn() }
    onSnapshotChange = vi.fn<() => void>()
    onFilesChange = vi.fn<() => void>()
    service = new FileService(store as unknown as Store, { onSnapshotChange, onFilesChange, runningAgentNames: () => [] })
  })

  afterEach(() => {
    vi.useRealTimers()
    fs.rmSync(project, { recursive: true, force: true })
  })

  it('Read 중에는 작업 중으로 표시되고, 종료해도 최소 표시 시간 뒤에 해제되며 수정 이력/로그는 남기지 않는다', () => {
    service.onToolStart(project, A, 'Read', { file_path: path.join(project, 'a.txt') }, 't1')
    expect(service.marks(project)['a.txt'].workers).toEqual(['A'])
    service.onToolEnd('t1', true)
    expect(service.marks(project)['a.txt'].workers).toEqual(['A'])
    vi.advanceTimersByTime(2000)
    expect(service.marks(project)['a.txt'].workers).toEqual([])
    expect(store.addLog).not.toHaveBeenCalled()
    expect(store.data.marks[project]['a.txt']).toEqual({ lastWork: { agentName: 'A', at: expect.any(Number) } })
    expect(onFilesChange).not.toHaveBeenCalled()
  })

  it('Read 실패 종료도 해제된다', () => {
    service.onToolStart(project, A, 'Read', { file_path: 'a.txt' }, 't1')
    service.onToolEnd('t1', false)
    vi.advanceTimersByTime(2000)
    expect(service.marks(project)['a.txt'].workers).toEqual([])
  })

  it('Grep/Glob은 path가 파일일 때만 표시한다', () => {
    service.onToolStart(project, A, 'Grep', { pattern: 'x', path: 'a.txt' }, 't1')
    service.onToolStart(project, A, 'Glob', { pattern: '*', path: 'src' }, 't2')
    service.onToolStart(project, A, 'Grep', { pattern: 'x' }, 't3')
    expect(Object.keys(service.marks(project))).toEqual(['a.txt'])
  })

  it('프로젝트 밖 파일은 표시하지 않는다', () => {
    service.onToolStart(project, A, 'Read', { file_path: path.join(os.tmpdir(), 'outside.txt') }, 't1')
    expect(service.marks(project)).toEqual({})
  })

  it('같은 파일을 여러 에이전트가 보면 모두 한 번씩 표시되고, 한쪽이 끝나도 다른 쪽은 유지된다', () => {
    service.onToolStart(project, A, 'Read', { file_path: 'a.txt' }, 't1')
    service.onToolStart(project, B, 'Read', { file_path: 'a.txt' }, 't2')
    service.onToolStart(project, A, 'Grep', { pattern: 'x', path: 'a.txt' }, 't3') // 같은 에이전트의 중복 호출
    expect(service.marks(project)['a.txt'].workers).toEqual(['A', 'B'])
    vi.advanceTimersByTime(2000)
    service.onToolEnd('t1', true)
    expect(service.marks(project)['a.txt'].workers).toEqual(['B', 'A'])
    service.onToolEnd('t3', true)
    expect(service.marks(project)['a.txt'].workers).toEqual(['B'])
  })

  it('에이전트 종료 시 그 에이전트의 표시만 정리된다', () => {
    service.onToolStart(project, A, 'Read', { file_path: 'a.txt' }, 't1')
    service.onToolStart(project, B, 'Read', { file_path: 'a.txt' }, 't2')
    service.clearAgent('a')
    expect(service.marks(project)['a.txt'].workers).toEqual(['B'])
  })

  it('쓰기 도구는 종료 시 마지막 수정과 로그를 남긴다(기존 동작 유지)', () => {
    service.onToolStart(project, A, 'Write', { file_path: 'new.txt' }, 't1')
    expect(service.marks(project)['new.txt'].workers).toEqual(['A'])
    service.onToolEnd('t1', true)
    vi.advanceTimersByTime(2000)
    const mark = service.marks(project)['new.txt']
    expect(mark.workers).toEqual([])
    expect(mark.lastBy).toBe('A')
    expect(store.addLog).toHaveBeenCalledWith(project, expect.objectContaining({ kind: 'file_created', agentName: 'A' }))
  })

  it('마지막 작업자는 읽기 후에도 남고, 진행 중 작업자가 있으면 last는 채우지 않는다', () => {
    service.onToolStart(project, A, 'Read', { file_path: 'a.txt' }, 't1')
    service.onToolEnd('t1', true)
    vi.advanceTimersByTime(2000)
    let mark = service.marks(project)['a.txt']
    expect(mark.workers).toEqual([])
    expect(mark.last).toEqual({ agentName: 'A', at: expect.any(Number) })
    service.onToolStart(project, B, 'Read', { file_path: 'a.txt' }, 't2')
    mark = service.marks(project)['a.txt']
    expect(mark.workers).toEqual(['B'])
    expect(mark.last).toBeUndefined()
  })

  it('쓰기 기록은 마지막 작업자를 지우지 않는다', () => {
    service.onToolStart(project, A, 'Write', { file_path: 'new.txt' }, 't1')
    service.onToolEnd('t1', true)
    vi.advanceTimersByTime(2000)
    const mark = service.marks(project)['new.txt']
    expect(mark.lastBy).toBe('A')
    expect(mark.last?.agentName).toBe('A')
  })

  it('읽기와 쓰기가 겹쳐도 읽기 종료가 수정 기록을 만들지 않는다', () => {
    service.onToolStart(project, A, 'Read', { file_path: 'a.txt' }, 't1')
    service.onToolStart(project, B, 'Edit', { file_path: 'a.txt' }, 't2')
    service.onToolEnd('t1', true)
    expect(store.addLog).not.toHaveBeenCalled()
    service.onToolEnd('t2', true)
    expect(store.addLog).toHaveBeenCalledTimes(1)
    expect(service.marks(project)['a.txt'].lastBy).toBe('B')
  })
})

describe('FileService.readImage', () => {
  let project: string
  let outside: string
  let service: FileService

  beforeEach(() => {
    project = fs.mkdtempSync(path.join(os.tmpdir(), 'agentspace-img-'))
    outside = fs.mkdtempSync(path.join(os.tmpdir(), 'agentspace-out-'))
    fs.mkdirSync(path.join(project, 'docs'))
    fs.writeFileSync(path.join(project, 'docs', 'p.png'), Buffer.from([1, 2, 3]))
    fs.writeFileSync(path.join(project, 'docs', 'n.txt'), 'x')
    fs.writeFileSync(path.join(outside, 'secret.png'), Buffer.from([9]))
    service = new FileService({ data: { marks: {} } } as unknown as Store, { onSnapshotChange: () => {}, onFilesChange: () => {}, runningAgentNames: () => [] })
  })

  afterEach(() => {
    fs.rmSync(project, { recursive: true, force: true })
    fs.rmSync(outside, { recursive: true, force: true })
  })

  it('프로젝트 안의 이미지는 data URL', async () => {
    expect(await service.readImage(project, 'docs/a.md', 'p.png')).toBe('data:image/png;base64,AQID')
  })
  it('이미지가 아닌 확장자, 없는 파일, 외부 URL은 undefined', async () => {
    expect(await service.readImage(project, 'docs/a.md', 'n.txt')).toBeUndefined()
    expect(await service.readImage(project, 'docs/a.md', 'none.png')).toBeUndefined()
    expect(await service.readImage(project, 'docs/a.md', 'https://e.com/p.png')).toBeUndefined()
  })
  it('프로젝트 밖으로 나가는 경로는 거부', async () => {
    const rel = path.relative(path.join(project, 'docs'), path.join(outside, 'secret.png')).split(path.sep).join('/')
    expect(await service.readImage(project, 'docs/a.md', rel)).toBeUndefined()
  })
})
