import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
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
    service = new FileService(store as unknown as Store, { onSnapshotChange, onFilesChange, runningAgents: () => [] })
  })

  afterEach(() => {
    vi.useRealTimers()
    fs.rmSync(project, { recursive: true, force: true })
  })

  it('Read 중에는 작업 중으로 표시되고, 종료해도 최소 표시 시간 뒤에 해제되며 수정 이력/로그는 남기지 않는다', () => {
    service.onToolStart(project, A, 'Read', { file_path: path.join(project, 'a.txt') }, 't1')
    expect(service.marks(project)['a.txt'].workers).toEqual([{ agentName: 'A', agentId: 'a' }])
    service.onToolEnd('t1', true)
    expect(service.marks(project)['a.txt'].workers).toEqual([{ agentName: 'A', agentId: 'a' }])
    vi.advanceTimersByTime(2000)
    expect(service.marks(project)['a.txt'].workers).toEqual([])
    expect(store.addLog).not.toHaveBeenCalled()
    expect(store.data.marks[project]['a.txt']).toEqual({ lastWorks: [{ agentName: 'A', agentId: 'a', at: expect.any(Number) }] })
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
    expect(service.marks(project)['a.txt'].workers).toEqual([{ agentName: 'A', agentId: 'a' }, { agentName: 'B', agentId: 'b' }])
    vi.advanceTimersByTime(2000)
    service.onToolEnd('t1', true)
    expect(service.marks(project)['a.txt'].workers).toEqual([{ agentName: 'B', agentId: 'b' }, { agentName: 'A', agentId: 'a' }])
    service.onToolEnd('t3', true)
    expect(service.marks(project)['a.txt'].workers).toEqual([{ agentName: 'B', agentId: 'b' }])
  })

  it('에이전트 종료 시 그 에이전트의 표시만 정리된다', () => {
    service.onToolStart(project, A, 'Read', { file_path: 'a.txt' }, 't1')
    service.onToolStart(project, B, 'Read', { file_path: 'a.txt' }, 't2')
    service.clearAgent('a')
    expect(service.marks(project)['a.txt'].workers).toEqual([{ agentName: 'B', agentId: 'b' }])
  })

  it('쓰기 도구는 종료 시 마지막 수정과 로그를 남긴다(기존 동작 유지)', () => {
    service.onToolStart(project, A, 'Write', { file_path: 'new.txt' }, 't1')
    expect(service.marks(project)['new.txt'].workers).toEqual([{ agentName: 'A', agentId: 'a' }])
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
    expect(mark.lasts).toEqual([{ agentName: 'A', agentId: 'a', at: expect.any(Number) }])
    service.onToolStart(project, B, 'Read', { file_path: 'a.txt' }, 't2')
    mark = service.marks(project)['a.txt']
    expect(mark.workers).toEqual([{ agentName: 'B', agentId: 'b' }])
    expect(mark.lasts).toEqual([{ agentName: 'A', agentId: 'a', at: expect.any(Number) }]) // 진행 중인 B만 제외
    service.onToolStart(project, A, 'Read', { file_path: 'a.txt' }, 't3')
    expect(service.marks(project)['a.txt'].lasts).toEqual([])
  })

  it('에이전트의 마지막 작업 위치는 프로젝트 내 1곳만 유지되고 빈 레코드는 정리된다', () => {
    fs.writeFileSync(path.join(project, 'b.txt'), 'y')
    service.onToolStart(project, A, 'Read', { file_path: 'a.txt' }, 't1')
    service.onToolStart(project, B, 'Read', { file_path: 'a.txt' }, 't2')
    service.onToolEnd('t1', true)
    service.onToolEnd('t2', true)
    vi.advanceTimersByTime(2000)
    service.onToolStart(project, A, 'Read', { file_path: 'b.txt' }, 't3')
    vi.advanceTimersByTime(2000)
    const marks = service.marks(project)
    expect(marks['a.txt'].lasts.map((l) => l.agentName)).toEqual(['B'])
    expect(marks['b.txt'].lasts.map((l) => l.agentName)).toEqual([])
    service.onToolEnd('t3', true)
    vi.advanceTimersByTime(2000)
    expect(service.marks(project)['b.txt'].lasts.map((l) => l.agentName)).toEqual(['A'])
    expect(store.data.marks[project]['a.txt']).toEqual({ lastWorks: [{ agentName: 'B', agentId: 'b', at: expect.any(Number) }] })
  })

  it('옛 lastWork 형식과 중복은 조회 시 정리된다', () => {
    store.data.marks[project] = {
      'a.txt': { lastWork: { agentName: 'A', at: 1 } },
      'old.txt': { lastWorks: [{ agentName: 'A', at: 5 }, { agentName: 'B', at: 2 }] },
      'empty.txt': {}
    }
    const marks = service.marks(project)
    expect(marks['a.txt']).toBeUndefined()
    expect(marks['empty.txt']).toBeUndefined()
    expect(marks['old.txt'].lasts).toEqual([{ agentName: 'B', at: 2 }, { agentName: 'A', at: 5 }])
    expect(store.data.marks[project]['a.txt']).toBeUndefined()
  })

  it('쓰기 기록은 마지막 작업자를 지우지 않는다', () => {
    service.onToolStart(project, A, 'Write', { file_path: 'new.txt' }, 't1')
    service.onToolEnd('t1', true)
    vi.advanceTimersByTime(2000)
    const mark = service.marks(project)['new.txt']
    expect(mark.lastBy).toBe('A')
    expect(mark.lasts[0]?.agentName).toBe('A')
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
    service = new FileService({ data: { marks: {} } } as unknown as Store, { onSnapshotChange: () => {}, onFilesChange: () => {}, runningAgents: () => [] })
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

describe('FileService.readImageFile', () => {
  let dir: string
  const service = new FileService({ data: { marks: {} } } as unknown as Store, { onSnapshotChange: () => {}, onFilesChange: () => {}, runningAgents: () => [] })
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentspace-gen-'))
    fs.writeFileSync(path.join(dir, 'a.png'), Buffer.from([1, 2, 3]))
    fs.writeFileSync(path.join(dir, 'a.svg'), '<svg/>')
    fs.writeFileSync(path.join(dir, 'a.txt'), 'x')
  })
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

  it('절대 경로 이미지를 data URL로(프로젝트 밖 포함)', async () => {
    expect(await service.readImageFile(path.join(dir, 'a.png'))).toBe('data:image/png;base64,AQID')
  })
  it('상대 경로·이미지가 아닌 파일·svg·크기 초과·없는 파일은 undefined', async () => {
    expect(await service.readImageFile('a.png')).toBeUndefined()
    expect(await service.readImageFile(path.join(dir, 'a.txt'))).toBeUndefined()
    expect(await service.readImageFile(path.join(dir, 'a.svg'))).toBeUndefined()
    expect(await service.readImageFile(path.join(dir, 'a.png'), 2)).toBeUndefined()
    expect(await service.readImageFile(path.join(dir, 'none.png'))).toBeUndefined()
  })
})

describe('FileService.resolveFileLinks', () => {
  let project: string
  let outside: string
  let service: FileService

  beforeEach(() => {
    project = fs.mkdtempSync(path.join(os.tmpdir(), 'agentspace-link-'))
    outside = fs.mkdtempSync(path.join(os.tmpdir(), 'agentspace-out-'))
    fs.mkdirSync(path.join(project, 'docs'))
    fs.mkdirSync(path.join(project, 'src'))
    fs.writeFileSync(path.join(project, 'docs', 'a.md'), '#')
    fs.writeFileSync(path.join(project, 'docs', 'b.md'), '#')
    fs.writeFileSync(path.join(project, 'src', 'x.ts'), '')
    fs.writeFileSync(path.join(outside, 'secret.md'), 's')
    service = new FileService({ data: { marks: {} } } as unknown as Store, { onSnapshotChange: () => {}, onFilesChange: () => {}, runningAgents: () => [] })
  })

  afterEach(() => {
    fs.rmSync(project, { recursive: true, force: true })
    fs.rmSync(outside, { recursive: true, force: true })
  })

  const resolve = (targets: string[]) => service.resolveFileLinks(project, 'docs/a.md', targets)

  it('md 폴더 기준, 루트 기준, 백슬래시, #·? 접미사, 프로젝트 안에서 끝나는 ..', async () => {
    expect(await resolve(['b.md', 'src/x.ts', 'src\\x.ts', 'b.md#sec', 'b.md?x=1', '../src/x.ts', '/src/x.ts'])).toEqual([
      'docs/b.md', 'src/x.ts', 'src/x.ts', 'docs/b.md', 'docs/b.md', 'src/x.ts', 'src/x.ts'
    ])
  })
  it('없는 파일, 디렉터리는 undefined', async () => {
    expect(await resolve(['none.md', 'src', 'src/'])).toEqual([undefined, undefined, undefined])
  })
  it('프로젝트 밖(.. 탈출, 절대 경로, 스킴, //)은 undefined', async () => {
    const up = path.relative(path.join(project, 'docs'), path.join(outside, 'secret.md')).split(path.sep).join('/')
    const abs = path.join(outside, 'secret.md')
    expect(await resolve([up, abs, abs.split(path.sep).join('/'), 'file:///' + abs, '//server/x.md'])).toEqual([undefined, undefined, undefined, undefined, undefined])
  })
  it('심볼릭 링크로 프로젝트 밖을 가리키면 undefined', async () => {
    try {
      fs.symlinkSync(outside, path.join(project, 'link'), 'junction')
    } catch {
      return // 링크를 만들 수 없는 환경
    }
    expect(await resolve(['/link/secret.md'])).toEqual([undefined])
  })
  it('개수·길이 상한을 넘는 것은 확인하지 않는다', async () => {
    const many = Array.from({ length: 600 }, () => 'b.md')
    const result = await resolve(many)
    expect(result).toHaveLength(500)
    expect(result.every((r) => r === 'docs/b.md')).toBe(true)
    expect(await resolve(['./'.repeat(600) + 'b.md'])).toEqual([undefined])
  })
})

describe('FileService 감시기 변경의 행위자', () => {
  let project: string
  let store: { data: { marks: Record<string, Record<string, { lastBy?: string }>> }; addLog: ReturnType<typeof vi.fn> }
  let service: FileService
  const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

  beforeEach(async () => {
    project = fs.mkdtempSync(path.join(os.tmpdir(), 'agentspace-actor-'))
    store = { data: { marks: {} }, addLog: vi.fn() }
    // 실행 중인 에이전트가 없는 상태(이미 턴이 끝남)를 재현한다.
    service = new FileService(store as unknown as Store, { onSnapshotChange: () => {}, onFilesChange: () => {}, runningAgents: () => [] })
    await service.startWatch(project)
  })

  afterEach(() => {
    service.stopWatch()
    fs.rmSync(project, { recursive: true, force: true })
  })

  it('Bash 호출 직후 실행이 끝난 뒤 감시기가 잡은 변경은 그 에이전트 이름으로 기록된다(외부 아님)', async () => {
    service.onToolStart(project, { id: 'a', name: 'A' }, 'Bash', { command: 'echo x > out.txt' }, 't1')
    service.onToolEnd('t1', true)
    fs.writeFileSync(path.join(project, 'out.txt'), 'x')
    await wait(1200)
    expect(store.addLog).toHaveBeenCalledWith(project, expect.objectContaining({ kind: 'file_created', agentName: 'A' }))
    expect(store.data.marks[project]['out.txt'].lastBy).toBe('A')
    expect(service.marks(project)['out.txt'].lasts.map((l) => l.agentName)).toEqual(['A']) // 마지막 작업 위치도 갱신
  })

  it('에이전트 도구 호출이 없으면 외부로 기록된다', async () => {
    fs.writeFileSync(path.join(project, 'user.txt'), 'x')
    await wait(1200)
    expect(store.addLog).toHaveBeenCalledWith(project, expect.objectContaining({ agentName: '외부' }))
    expect(service.marks(project)['user.txt'].lasts).toEqual([])
  })
})

describe('FileService 서브에이전트 귀속', () => {
  let project: string
  let store: { data: { marks: Record<string, Record<string, any>> }; addLog: ReturnType<typeof vi.fn> }
  let service: FileService
  const A = { id: 'a', name: 'A' }
  const names: Record<string, string> = { s1: 'Explore', s2: 'worker' }

  beforeEach(() => {
    vi.useFakeTimers()
    project = fs.mkdtempSync(path.join(os.tmpdir(), 'agentspace-sub-'))
    store = { data: { marks: {} }, addLog: vi.fn() }
    service = new FileService(store as unknown as Store, { onSnapshotChange: () => {}, onFilesChange: () => {}, runningAgents: () => [{ agentName: 'A', agentId: 'a' }], subagentName: (_a, id) => names[id] })
  })
  afterEach(() => {
    vi.useRealTimers()
    fs.rmSync(project, { recursive: true, force: true })
  })

  it('서브에이전트의 Write는 로그·마지막 수정자·작업 중 표시 모두 서브에이전트(부모 이름 함께)로 남는다', () => {
    service.onToolStart(project, A, 'Write', { file_path: 'x.txt', content: 'x' }, 't1', 's1')
    expect(service.marks(project)['x.txt'].workers).toEqual([{ agentName: 'A', agentId: 'a', sub: 'Explore' }])
    service.onToolEnd('t1', true)
    expect(store.addLog).toHaveBeenCalledWith(project, expect.objectContaining({ kind: 'file_created', agentName: 'A', agentId: 'a', sub: 'Explore' }))
    const mark = store.data.marks[project]['x.txt']
    expect(mark.lastBy).toBe('A')
    expect(mark.lastSub).toBe('Explore')
    expect(mark.lastById).toBe('a')
    expect(mark.lastWorks).toEqual([{ agentName: 'A', agentId: 'a', sub: 'Explore', at: expect.any(Number) }])
  })

  it('에이전트가 직접 한 일은 sub 없이 기록되고, 같은 이름의 서브와 마지막 작업이 따로 유지된다', () => {
    service.onToolStart(project, A, 'Write', { file_path: 'a.txt', content: 'x' }, 't1')
    service.onToolEnd('t1', true)
    service.onToolStart(project, A, 'Write', { file_path: 'b.txt', content: 'x' }, 't2', 's1')
    service.onToolEnd('t2', true)
    vi.advanceTimersByTime(2000)
    const marks = service.marks(project)
    expect(marks['a.txt'].lasts).toEqual([{ agentName: 'A', agentId: 'a', at: expect.any(Number) }])
    expect(marks['a.txt'].lastSub).toBeUndefined()
    expect(marks['b.txt'].lasts).toEqual([{ agentName: 'A', agentId: 'a', sub: 'Explore', at: expect.any(Number) }])
    expect(store.addLog.mock.calls[0][1]).not.toHaveProperty('sub')
  })

  it('서브 이름이 부모 이름과 같아도 별개 주체이고, 서브가 이미 끝났거나 모르는 id여도 기록된 이름으로 남는다', () => {
    names.s3 = 'A'
    service.onToolStart(project, A, 'Write', { file_path: 'a.txt', content: 'x' }, 't1', 's3')
    service.onToolStart(project, A, 'Write', { file_path: 'a.txt', content: 'x' }, 't2')
    expect(service.marks(project)['a.txt'].workers).toEqual([{ agentName: 'A', agentId: 'a', sub: 'A' }, { agentName: 'A', agentId: 'a' }])
    service.onToolStart(project, A, 'Write', { file_path: 'c.txt', content: 'x' }, 't3', 'gone')
    expect(service.marks(project)['c.txt'].workers).toEqual([{ agentName: 'A', agentId: 'a', sub: '서브에이전트' }])
  })

  it.each(['mcp__agentspace__run_subagent', 'mcp__agentspace__wait_subagent', 'agentspace.run_subagent', 'agentspace.wait_subagent'])(
    '%s 호출은 호출자의 최근 작업으로 보지 않는다: 도구로 부른 서브의 셸 변경은 그 서브의 것(호출자가 메인·내장 서브)',
    async (tool) => {
      vi.useRealTimers()
      for (const [caller, file] of [[undefined, 'by-main.txt'], ['s2', 'by-sub.txt']] as const) {
        const subs = [...(caller ? [{ agentName: 'A', agentId: 'a', sub: 'worker' }] : []), { agentName: 'A', agentId: 'a', sub: 'reviewer' }]
        names.run = 'reviewer'
        store.addLog.mockClear()
        service = new FileService(store as unknown as Store, { onSnapshotChange: () => {}, onFilesChange: () => {}, runningAgents: () => [{ agentName: 'A', agentId: 'a' }], runningSubagents: () => subs, subagentName: (_a, id) => names[id] })
        await service.startWatch(project)
        service.onToolStart(project, A, tool, {}, 'call', caller)
        service.onToolStart(project, A, 'Bash', { command: 'x' }, 'cmd', 'run')
        service.onToolEnd('cmd', true)
        await new Promise((r) => setTimeout(r, 20)) // 같은 밀리초면 '가장 최근'이 드러나지 않는다
        service.onToolEnd('call', true) // 실행이 끝나 호출이 돌아온 뒤에 감시기가 변경을 본다
        fs.writeFileSync(path.join(project, file), 'x')
        await new Promise((r) => setTimeout(r, 1200))
        service.stopWatch()
        expect(store.addLog).toHaveBeenCalledWith(project, expect.objectContaining({ kind: 'file_created', sub: 'reviewer' }))
      }
    }
  )

  it('감시기: 에이전트가 서브를 기다리는 중 Bash로 서브가 바꾼 파일은 서브 이름으로 기록된다', async () => {
    vi.useRealTimers()
    service.onToolStart(project, A, 'Bash', { command: 'echo' }, 't1', 's1')
    await service.startWatch(project)
    fs.writeFileSync(path.join(project, 'out.txt'), 'x')
    await new Promise((r) => setTimeout(r, 1200))
    service.stopWatch()
    expect(store.addLog).toHaveBeenCalledWith(project, expect.objectContaining({ kind: 'file_created', agentName: 'A', agentId: 'a', sub: 'Explore' }))
  })

  it('깊이 0/1/2 귀속: 훅 호출은 각자 이름으로, 서브가 서브를 기다리는 중 Bash로 바뀐 파일은 가장 안쪽 서브 이름으로 기록된다', async () => {
    vi.useRealTimers()
    names.s4 = 'Plan' // s1(Explore)이 띄운 깊이 2 서브
    const subs = [{ agentName: 'A', agentId: 'a', sub: 'Explore' }, { agentName: 'A', agentId: 'a', sub: 'Plan' }]
    service = new FileService(store as unknown as Store, { onSnapshotChange: () => {}, onFilesChange: () => {}, runningAgents: () => [{ agentName: 'A', agentId: 'a' }], runningSubagents: () => subs, subagentName: (_a, id) => names[id] })
    service.onToolStart(project, A, 'Write', { file_path: 'd0.txt', content: 'x' }, 'w0')
    service.onToolStart(project, A, 'Write', { file_path: 'd1.txt', content: 'x' }, 'w1', 's1')
    service.onToolStart(project, A, 'Write', { file_path: 'd2.txt', content: 'x' }, 'w2', 's4')
    const marks = service.marks(project)
    expect(marks['d0.txt'].workers).toEqual([{ agentName: 'A', agentId: 'a' }])
    expect(marks['d1.txt'].workers).toEqual([{ agentName: 'A', agentId: 'a', sub: 'Explore' }])
    expect(marks['d2.txt'].workers).toEqual([{ agentName: 'A', agentId: 'a', sub: 'Plan' }])
    for (const t of ['w0', 'w1', 'w2']) service.onToolEnd(t, true)
    store.addLog.mockClear()
    service = new FileService(store as unknown as Store, { onSnapshotChange: () => {}, onFilesChange: () => {}, runningAgents: () => [{ agentName: 'A', agentId: 'a' }], runningSubagents: () => subs, subagentName: (_a, id) => names[id] }) // 최근 호출 기록 초기화
    await service.startWatch(project)
    service.onToolStart(project, A, 'Agent', { prompt: 'x' }, 'ta') // 깊이 1이 깊이 2를 띄움
    service.onToolStart(project, A, 'Bash', { command: 'echo' }, 'b2', 's4') // 깊이 2만 도구 사용, 깊이 1은 기다리는 중
    fs.writeFileSync(path.join(project, 'nested.txt'), 'x')
    await new Promise((r) => setTimeout(r, 1200))
    service.stopWatch()
    const created = store.addLog.mock.calls.map((c) => c[1]).filter((l) => l.kind === 'file_created')
    expect(created.length).toBeGreaterThan(0)
    expect(created.every((l) => l.agentName === 'A' && l.sub === 'Plan')).toBe(true)
  })

  it('알 수 없음 회귀: 부모의 Agent 도구 호출(시작·종료)이 최근 호출로 잡혀도 서브가 한 변경은 서브 이름으로 기록된다', async () => {
    vi.useRealTimers()
    const subs = [{ agentName: 'A', agentId: 'a', sub: 'Explore' }]
    service = new FileService(store as unknown as Store, { onSnapshotChange: () => {}, onFilesChange: () => {}, runningAgents: () => [{ agentName: 'A', agentId: 'a' }], runningSubagents: () => subs, subagentName: (_a, id) => names[id] })
    await service.startWatch(project)
    service.onToolStart(project, A, 'Agent', { prompt: 'x' }, 'ta') // 서브 시작 직후
    service.onToolStart(project, A, 'Bash', { command: 'echo' }, 't1', 's1')
    service.onToolEnd('t1', true)
    fs.writeFileSync(path.join(project, 'out.txt'), 'x')
    await new Promise((r) => setTimeout(r, 1200))
    service.onToolEnd('ta', true) // 서브 종료 직후(부모 Agent 호출 종료)
    fs.writeFileSync(path.join(project, 'out2.txt'), 'x')
    await new Promise((r) => setTimeout(r, 1200))
    service.stopWatch()
    const created = store.addLog.mock.calls.map((c) => c[1]).filter((l) => l.kind === 'file_created')
    expect(created.every((l) => l.agentName === 'A' && l.sub === 'Explore')).toBe(true)
    expect(created.length).toBeGreaterThanOrEqual(2)
  })

  it('감시기: 도구 호출 없이 바뀐 파일도 실행 중인 에이전트의 id로 로그·마지막 수정자·마지막 작업에 남는다', async () => {
    vi.useRealTimers()
    await service.startWatch(project)
    fs.writeFileSync(path.join(project, 'bg.txt'), 'x')
    await new Promise((r) => setTimeout(r, 1200))
    service.stopWatch()
    expect(store.addLog).toHaveBeenCalledWith(project, expect.objectContaining({ agentName: 'A', agentId: 'a' }))
    const mark = service.marks(project)['bg.txt']
    expect(mark.lastById).toBe('a')
    expect(mark.lasts).toEqual([{ agentName: 'A', agentId: 'a', at: expect.any(Number) }])
  })

  it('이름이 같은 두 에이전트는 작업 중·마지막 작업이 따로 남고, 같은 이름의 id 없는 옛 작업 위치는 새 작업이 정리한다', () => {
    store.data.marks[project] = { 'old.txt': { lastWorks: [{ agentName: 'A', at: 1 }] } }
    const twin = { id: 'b', name: 'A' }
    service.onToolStart(project, A, 'Write', { file_path: 'a.txt', content: 'x' }, 't1')
    service.onToolStart(project, twin, 'Write', { file_path: 'a.txt', content: 'x' }, 't2')
    expect(service.marks(project)['a.txt'].workers).toEqual([{ agentName: 'A', agentId: 'a' }, { agentName: 'A', agentId: 'b' }])
    expect(store.data.marks[project]['old.txt']).toBeUndefined()
    service.onToolEnd('t1', true)
    service.onToolEnd('t2', true)
    vi.advanceTimersByTime(2000)
    expect(service.marks(project)['a.txt'].lasts.map((l) => l.agentId)).toEqual(['a', 'b'])
  })

  it('예전 기록(sub 없는 lastWorks·lastBy)은 그대로 읽힌다', () => {
    store.data.marks[project] = { 'old.txt': { lastBy: 'A', lastAt: 1, lastWorks: [{ agentName: 'A', at: 1 }] } }
    const m = service.marks(project)['old.txt']
    expect(m.lastBy).toBe('A')
    expect(m.lastSub).toBeUndefined()
    expect(m.lasts).toEqual([{ agentName: 'A', at: 1 }])
  })
})

describe('FileService.readChatImage', () => {
  let project: string
  let outside: string
  const service = new FileService({ data: { marks: {} } } as unknown as Store, { onSnapshotChange: () => {}, onFilesChange: () => {}, runningAgents: () => [] })
  beforeEach(() => {
    project = fs.mkdtempSync(path.join(os.tmpdir(), 'agentspace-chat-'))
    outside = fs.mkdtempSync(path.join(os.tmpdir(), 'agentspace-chatout-'))
    fs.mkdirSync(path.join(project, 'img dir'))
    fs.writeFileSync(path.join(project, 'img dir', 'p.png'), Buffer.from([1, 2, 3]))
    fs.writeFileSync(path.join(project, 'a.svg'), '<svg/>')
    fs.writeFileSync(path.join(project, 'n.txt'), 'x')
    fs.writeFileSync(path.join(outside, 'secret.png'), Buffer.from([9]))
  })
  afterEach(() => {
    fs.rmSync(project, { recursive: true, force: true })
    fs.rmSync(outside, { recursive: true, force: true })
  })

  it('프로젝트 안 절대 경로·상대 경로·file:// 이미지를 읽고, SVG도 data URL로 준다', async () => {
    const abs = path.join(project, 'img dir', 'p.png')
    expect(await service.readChatImage(project, abs)).toBe('data:image/png;base64,AQID')
    expect(await service.readChatImage(project, abs.split(path.sep).join('/'))).toBe('data:image/png;base64,AQID')
    expect(await service.readChatImage(project, 'img dir/p.png')).toBe('data:image/png;base64,AQID')
    expect(await service.readChatImage(project, 'img%20dir/p.png')).toBe('data:image/png;base64,AQID')
    expect(await service.readChatImage(project, pathToFileURL(abs).href)).toBe('data:image/png;base64,AQID')
    expect(await service.readChatImage(project, 'a.svg')).toBe('data:image/svg+xml;base64,PHN2Zy8+')
  })
  it('프로젝트 밖(절대·상대·file://)은 거부', async () => {
    const secret = path.join(outside, 'secret.png')
    expect(await service.readChatImage(project, secret)).toBeUndefined()
    expect(await service.readChatImage(project, pathToFileURL(secret).href)).toBeUndefined()
    expect(await service.readChatImage(project, path.relative(project, secret))).toBeUndefined()
  })
  it('프로젝트 안 심볼릭 링크가 밖을 가리키면 거부', async () => {
    try {
      fs.symlinkSync(outside, path.join(project, 'link'), 'junction')
    } catch {
      return
    }
    expect(await service.readChatImage(project, 'link/secret.png')).toBeUndefined()
  })
  it('이미지가 아닌 확장자·없는 파일·외부 URL·UNC·큰 파일은 undefined', async () => {
    expect(await service.readChatImage(project, 'n.txt')).toBeUndefined()
    expect(await service.readChatImage(project, 'none.png')).toBeUndefined()
    expect(await service.readChatImage(project, 'https://e.com/p.png')).toBeUndefined()
    expect(await service.readChatImage(project, 'data:image/png;base64,AA==')).toBeUndefined()
    expect(await service.readChatImage(project, '\\host\share\p.png')).toBeUndefined()
    fs.writeFileSync(path.join(project, 'big.png'), Buffer.alloc(8 * 1024 * 1024 + 1))
    expect(await service.readChatImage(project, 'big.png')).toBeUndefined()
  })
  it('file://host/share(UNC)는 realpath 호출 전에 거부', async () => {
    const spy = vi.spyOn(fs.promises, 'realpath')
    try {
      expect(await service.readChatImage(project, 'file://host/share/a.png')).toBeUndefined()
      expect(await service.readChatImage(project, 'file:////host/share/a.png')).toBeUndefined()
      expect(spy).not.toHaveBeenCalled()
    } finally {
      spy.mockRestore()
    }
  })
  it('readImage·readImageFile 동작은 그대로(SVG 거부는 readImageFile만)', async () => {
    expect(await service.readImageFile(path.join(project, 'a.svg'))).toBeUndefined()
    expect(await service.readImage(project, 'x.md', 'img dir/p.png')).toBe('data:image/png;base64,AQID')
  })
})

describe('FileService 폴더 변경 감시', () => {
  let project: string
  let store: { data: { marks: Record<string, Record<string, { lastBy?: string }>> }; addLog: ReturnType<typeof vi.fn> }
  let service: FileService
  let onFilesChange: ReturnType<typeof vi.fn<() => void>>
  const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
  const texts = (): string[] => store.addLog.mock.calls.map((c) => c[1].text as string)
  const p = (...s: string[]): string => path.join(project, ...s)

  beforeEach(() => {
    project = fs.mkdtempSync(path.join(os.tmpdir(), 'agentspace-dirwatch-'))
    fs.mkdirSync(p('empty'))
    fs.mkdirSync(p('full', 'inner'), { recursive: true })
    fs.writeFileSync(p('full', 'inner', 'a.txt'), 'x')
    fs.writeFileSync(p('full', 'b.txt'), 'x')
    store = { data: { marks: {} }, addLog: vi.fn() }
    onFilesChange = vi.fn()
    service = new FileService(store as unknown as Store, { onSnapshotChange: () => {}, onFilesChange, runningAgents: () => [{ agentName: 'A', agentId: 'a' }] })
  })
  afterEach(() => {
    service.stopWatch()
    fs.rmSync(project, { recursive: true, force: true })
  })

  it('빈 폴더를 제거하면 트리를 다시 읽도록 알리고 폴더 제거를 기록한다(파일이 없어도)', async () => {
    await service.startWatch(project)
    fs.rmdirSync(p('empty'))
    await wait(1000)
    expect(onFilesChange).toHaveBeenCalled()
    expect(texts()).toEqual(['폴더 제거: empty'])
    expect(store.addLog.mock.calls[0][1]).toMatchObject({ kind: 'folder_removed', agentName: 'A' })
  })

  it('빈 폴더를 만들면 알리고 폴더 생성을 기록하며 수정자 표시를 남긴다', async () => {
    await service.startWatch(project)
    fs.mkdirSync(p('made'))
    await wait(1000)
    expect(onFilesChange).toHaveBeenCalled()
    expect(texts()).toEqual(['폴더 생성: made'])
    expect(store.data.marks[project].made.lastBy).toBe('A')
  })

  it('안에 파일이 있는 폴더를 지워도 폴더 하나만 기록한다(파일·하위 폴더 기록 없음)', async () => {
    await service.startWatch(project)
    fs.rmSync(p('full'), { recursive: true })
    await wait(1000)
    expect(texts()).toEqual(['폴더 제거: full'])
    expect(onFilesChange).toHaveBeenCalled()
  })

  it('중첩 폴더를 한 번에 만들면 가장 위 폴더 하나만 기록하고, 폴더 이름 변경은 제거+생성이다', async () => {
    await service.startWatch(project)
    fs.mkdirSync(p('x', 'y', 'z'), { recursive: true })
    await wait(1000)
    expect(texts()).toEqual(['폴더 생성: x'])
    store.addLog.mockClear()
    fs.renameSync(p('empty'), p('renamed'))
    await wait(1000)
    expect(texts().sort()).toEqual(['폴더 생성: renamed', '폴더 제거: empty'])
  })

  it('이미 알던 폴더 안 파일이 고쳐져도 폴더 기록은 없다', async () => {
    await service.startWatch(project)
    fs.writeFileSync(p('full', 'b.txt'), 'y')
    await wait(1000)
    expect(texts()).toEqual(['파일 수정: full/b.txt'])
  })

  it('앱 UI 폴더 생성·이름 변경·삭제를 기록하고 감시기가 중복 기록하지 않는다', async () => {
    await service.startWatch(project)
    await service.createEntry(project, '', 'ui', true)
    await service.renameEntry(project, 'ui', 'ui2')
    await service.deleteEntry(project, 'ui2', true)
    await wait(1000)
    expect(texts()).toEqual(['폴더 생성: ui', '폴더 제거: ui', '폴더 생성: ui2', '폴더 제거: ui2'])
  })

  it('Bash의 폴더 명령은 도구 호출 동안 그 폴더를 작업 중으로 표시하고 기록은 감시기만 남긴다', async () => {
    await service.startWatch(project)
    service.onToolStart(project, { id: 'a', name: 'A' }, 'Bash', { command: 'mkdir newd && rm -r empty && rm a.txt' }, 't1')
    expect(Object.keys(service.marks(project)).sort()).toEqual(['empty', 'newd'])
    expect(service.marks(project).newd.workers).toEqual([{ agentName: 'A', agentId: 'a' }])
    fs.mkdirSync(p('newd'))
    fs.rmdirSync(p('empty'))
    service.onToolEnd('t1', true)
    await wait(1000)
    expect(texts().sort()).toEqual(['폴더 생성: newd', '폴더 제거: empty'])
    await wait(1200)
    expect(service.marks(project).newd.workers).toEqual([])
  })
})

describe('FileService.fileSize', () => {
  let project: string
  let outside: string
  let service: FileService

  beforeEach(() => {
    project = fs.mkdtempSync(path.join(os.tmpdir(), 'agentspace-size-'))
    outside = fs.mkdtempSync(path.join(os.tmpdir(), 'agentspace-size-out-'))
    fs.mkdirSync(path.join(project, 'src'))
    fs.writeFileSync(path.join(project, 'src', 'a.txt'), '한글') // UTF-8 6바이트
    fs.writeFileSync(path.join(project, 'empty.bin'), '')
    fs.writeFileSync(path.join(outside, 'o.txt'), 'O')
    service = new FileService({ data: { marks: {} }, addLog: vi.fn() } as unknown as Store, { onSnapshotChange: () => {}, onFilesChange: () => {}, runningAgents: () => [] })
  })
  afterEach(() => {
    fs.rmSync(project, { recursive: true, force: true })
    fs.rmSync(outside, { recursive: true, force: true })
  })

  it('파일의 디스크 바이트 수를 돌려준다', async () => {
    expect(await service.fileSize(project, 'src/a.txt')).toBe(6)
    expect(await service.fileSize(project, 'empty.bin')).toBe(0)
  })

  it('폴더·없는 파일은 undefined', async () => {
    expect(await service.fileSize(project, 'src')).toBeUndefined()
    expect(await service.fileSize(project, '')).toBeUndefined()
    expect(await service.fileSize(project, 'none.txt')).toBeUndefined()
  })

  it('프로젝트 밖(상대·절대 경로, 링크)은 undefined', async () => {
    expect(await service.fileSize(project, `../${path.basename(outside)}/o.txt`)).toBeUndefined()
    expect(await service.fileSize(project, path.join(outside, 'o.txt'))).toBeUndefined()
    fs.symlinkSync(outside, path.join(project, 'link'), 'junction')
    expect(await service.fileSize(project, 'link/o.txt')).toBeUndefined()
  })
})
