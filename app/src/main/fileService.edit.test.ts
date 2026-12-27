import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FileService } from './fileService'
import type { Store } from './store'

describe('FileService 파일 디렉토리 편집', () => {
  let project: string
  let outside: string
  let service: FileService
  let trashed: string[]
  let logs: string[]
  const p = (...s: string[]): string => path.join(project, ...s)

  beforeEach(() => {
    project = fs.mkdtempSync(path.join(os.tmpdir(), 'agentspace-edit-'))
    outside = fs.mkdtempSync(path.join(os.tmpdir(), 'agentspace-out-'))
    fs.writeFileSync(p('a.txt'), 'A')
    fs.mkdirSync(p('src'))
    fs.writeFileSync(p('src', 'b.ts'), 'B')
    fs.mkdirSync(p('dir', 'sub'), { recursive: true })
    fs.writeFileSync(p('dir', 'sub', 'c.md'), 'C')
    trashed = []
    logs = []
    const store = { data: { marks: {} }, addLog: vi.fn((_p: string, e: { text: string }) => logs.push(e.text)) }
    service = new FileService(store as unknown as Store, {
      onSnapshotChange: () => {},
      onFilesChange: () => {},
      runningAgentNames: () => [],
      trashItem: async (abs) => {
        trashed.push(abs)
        fs.rmSync(abs, { recursive: true })
      }
    })
  })
  afterEach(() => {
    fs.rmSync(project, { recursive: true, force: true })
    fs.rmSync(outside, { recursive: true, force: true })
  })

  it('새 파일·새 폴더를 만들고 같은 이름이면 거부한다', async () => {
    expect(await service.createEntry(project, 'src', 'n.ts', false)).toBe('src/n.ts')
    expect(fs.readFileSync(p('src', 'n.ts'), 'utf-8')).toBe('')
    expect(await service.createEntry(project, '', 'newdir', true)).toBe('newdir')
    expect(logs).toContain('폴더 생성: newdir')
    expect(fs.statSync(p('newdir')).isDirectory()).toBe(true)
    await expect(service.createEntry(project, '', 'a.txt', false)).rejects.toThrow('이미')
    expect(fs.readFileSync(p('a.txt'), 'utf-8')).toBe('A')
    await expect(service.createEntry(project, '', 'x/y', false)).rejects.toThrow()
  })

  it('프로젝트 밖 경로는 모든 동작에서 막는다', async () => {
    fs.writeFileSync(path.join(outside, 'o.txt'), 'O')
    await expect(service.createEntry(project, '../' + path.basename(outside), 'n', false)).rejects.toThrow('밖')
    await expect(service.renameEntry(project, '../' + path.basename(outside) + '/o.txt', 'z')).rejects.toThrow('밖')
    await expect(service.deleteEntry(project, '../' + path.basename(outside) + '/o.txt', true)).rejects.toThrow('밖')
    await expect(service.pasteEntry(project, 'a.txt', '../' + path.basename(outside), false)).rejects.toThrow('밖')
    await expect(service.pasteEntry(project, '../' + path.basename(outside) + '/o.txt', '', false)).rejects.toThrow('밖')
    expect(fs.existsSync(path.join(outside, 'o.txt'))).toBe(true)
    await expect(service.deleteEntry(project, '', true)).rejects.toThrow()
  })

  it('이름 바꾸기: 파일·폴더, 충돌은 거부, 대소문자만 바꾸기는 허용', async () => {
    expect(await service.renameEntry(project, 'a.txt', 'z.txt')).toBe('z.txt')
    expect(fs.existsSync(p('a.txt'))).toBe(false)
    expect(await service.renameEntry(project, 'dir', 'dir2')).toBe('dir2')
    expect(fs.readFileSync(p('dir2', 'sub', 'c.md'), 'utf-8')).toBe('C')
    await expect(service.renameEntry(project, 'z.txt', 'src')).rejects.toThrow('이미')
    expect(await service.renameEntry(project, 'z.txt', 'Z.txt')).toBe('Z.txt')
    expect(fs.readdirSync(project)).toContain('Z.txt')
    expect(logs).toContain('폴더 제거: dir')
    expect(logs).toContain('폴더 생성: dir2')
    expect(logs.filter((l) => l.includes('c.md'))).toEqual([]) // 폴더 안 파일마다 기록하지 않는다
  })

  it('복사: 같은 폴더에 붙이면 \' 복사\' 접미, 폴더는 통째로 복사, 원본은 유지', async () => {
    expect(await service.pasteEntry(project, 'a.txt', '', false)).toBe('a 복사.txt')
    expect(await service.pasteEntry(project, 'a.txt', '', false)).toBe('a 복사 2.txt')
    expect(await service.pasteEntry(project, 'dir', 'src', false)).toBe('src/dir')
    expect(fs.readFileSync(p('src', 'dir', 'sub', 'c.md'), 'utf-8')).toBe('C')
    expect(fs.existsSync(p('dir', 'sub', 'c.md'))).toBe(true)
    expect(await service.pasteEntry(project, 'a.txt', 'src', false)).toBe('src/a.txt')
  })

  it('잘라내기 붙여넣기는 이동, 덮어쓰지 않고 이름이 겹치면 접미를 붙인다', async () => {
    fs.writeFileSync(p('src', 'a.txt'), 'other')
    expect(await service.pasteEntry(project, 'a.txt', 'src', true)).toBe('src/a 복사.txt')
    expect(fs.existsSync(p('a.txt'))).toBe(false)
    expect(fs.readFileSync(p('src', 'a.txt'), 'utf-8')).toBe('other')
    expect(await service.pasteEntry(project, 'src/b.ts', '', true)).toBe('b.ts')
    expect(await service.pasteEntry(project, 'b.ts', '', true)).toBe('b.ts') // 같은 폴더로 이동은 그대로
    expect(fs.readFileSync(p('b.ts'), 'utf-8')).toBe('B')
  })

  it('폴더를 자기 자신·하위 폴더로 옮기거나 복사하면 거부한다', async () => {
    await expect(service.pasteEntry(project, 'dir', 'dir/sub', true)).rejects.toThrow('자기 자신')
    await expect(service.pasteEntry(project, 'dir', 'dir', false)).rejects.toThrow('자기 자신')
    expect(fs.existsSync(p('dir', 'sub', 'c.md'))).toBe(true)
    await expect(service.pasteEntry(project, 'dir', 'a.txt', false)).rejects.toThrow('폴더가 아닙니다')
  })

  it('삭제: 기본은 휴지통, permanent면 영구 삭제, 휴지통이 없으면 실패하고 남긴다', async () => {
    await service.deleteEntry(project, 'a.txt', false)
    expect(trashed).toEqual([p('a.txt')])
    await service.deleteEntry(project, 'dir', true)
    expect(fs.existsSync(p('dir'))).toBe(false)
    expect(logs).toContain('폴더 제거: dir')
    expect(logs.filter((l) => l.includes('c.md'))).toEqual([])
    const bare = new FileService({ data: { marks: {} }, addLog: () => {} } as unknown as Store, { onSnapshotChange: () => {}, onFilesChange: () => {}, runningAgentNames: () => [] })
    await expect(bare.deleteEntry(project, 'src', false)).rejects.toThrow('휴지통')
    expect(fs.existsSync(p('src', 'b.ts'))).toBe(true)
  })
})
