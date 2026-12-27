import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FileService } from './fileService'
import type { Store } from './store'
import type { FileNode } from '../shared/types'

const names = (nodes: FileNode[]): string[] => nodes.map((n) => n.name)

describe('FileService.tree: 모든 폴더·파일 표시', () => {
  let project: string
  let service: FileService
  const write = (rel: string, body = 'x'): void => {
    fs.mkdirSync(path.dirname(path.join(project, rel)), { recursive: true })
    fs.writeFileSync(path.join(project, rel), body)
  }

  beforeEach(() => {
    project = fs.mkdtempSync(path.join(os.tmpdir(), 'agentspace-tree-'))
    const store = { data: { marks: {} }, addLog: vi.fn() }
    service = new FileService(store as unknown as Store, { onSnapshotChange: vi.fn(), onFilesChange: vi.fn(), runningAgentNames: () => [] })
  })
  afterEach(() => fs.rmSync(project, { recursive: true, force: true }))

  it('앞 폴더에 파일이 아주 많아도 뒤 폴더가 통째로 빠지지 않는다', async () => {
    for (let i = 0; i < 5100; i++) write(`a/f${i}.txt`)
    write('z/last.txt')
    const tree = await service.tree(project)
    expect(names(tree)).toEqual(['a', 'z'])
    expect(names(tree[1].children ?? [])).toEqual(['last.txt'])
  })

  it('out·dist·node_modules·.git 등 어떤 폴더·파일도 숨기지 않고, node_modules·.git은 내용을 읽지 않는 지연(lazy) 폴더로 보인다', async () => {
    write('dist/a.js')
    write('src/out/b.ts')
    write('out', 'file named out')
    write('node_modules/x/y.js')
    write('packages/p/node_modules/z/w.js')
    write('.git/config')
    write('.cache/c')
    const tree = await service.tree(project)
    expect(names(tree).sort()).toEqual(['.cache', '.git', 'dist', 'node_modules', 'out', 'packages', 'src'])
    expect(names(tree.find((n) => n.name === 'src')?.children ?? [])).toEqual(['out'])
    for (const n of ['node_modules', '.git']) {
      const node = tree.find((x) => x.name === n)
      expect(node).toMatchObject({ isDir: true, lazy: true })
      expect(node?.children).toBeUndefined()
    }
    const nested = tree.find((n) => n.name === 'packages')?.children?.[0].children?.[0]
    expect(nested).toMatchObject({ name: 'node_modules', rel: 'packages/p/node_modules', lazy: true })
    expect(nested?.children).toBeUndefined()
  })

  it('수만 개짜리 node_modules가 있어도 다른 폴더의 한도를 잠식하지 않고 빨리 훑는다', async () => {
    for (let i = 0; i < 6000; i++) write(`node_modules/pkg${i % 50}/f${i}.js`)
    for (let i = 0; i < 40; i++) write(`src/s${i}.ts`)
    write('z/last.txt')
    const t0 = Date.now()
    const tree = await service.tree(project)
    expect(Date.now() - t0).toBeLessThan(5000)
    expect(tree.find((n) => n.name === 'src')?.children).toHaveLength(40)
    expect(names(tree.find((n) => n.name === 'z')?.children ?? [])).toEqual(['last.txt'])
    expect(tree.find((n) => n.name === 'node_modules')?.children).toBeUndefined()
  })

  it('children(): 지연 폴더를 한 층씩 읽고(하위 폴더도 lazy), 프로젝트 밖·없는 경로는 빈 목록', async () => {
    write('node_modules/b.js')
    write('node_modules/a/i.js')
    write('node_modules/a/node_modules/deep.js')
    const top = await service.children(project, 'node_modules')
    expect(top.map((n) => [n.name, n.isDir, n.lazy ?? false])).toEqual([['a', true, true], ['b.js', false, false]])
    const a = await service.children(project, 'node_modules/a')
    expect(a.map((n) => n.rel)).toEqual(['node_modules/a/node_modules', 'node_modules/a/i.js'])
    expect(await service.children(project, '../')).toEqual([])
    expect(await service.children(project, 'nope')).toEqual([])
  })

  it('children(): 한 폴더 항목이 많아도 한도(5000개)까지만 준다', async () => {
    fs.mkdirSync(path.join(project, 'node_modules'))
    for (let i = 0; i < 5200; i++) fs.writeFileSync(path.join(project, 'node_modules', `f${i}.js`), '')
    expect(await service.children(project, 'node_modules')).toHaveLength(5000)
  })

  it('node_modules를 지워도 안의 파일마다 활동 로그를 남기지 않는다', async () => {
    for (let i = 0; i < 30; i++) write(`node_modules/p/f${i}.js`)
    write('src/a.ts')
    const addLog = vi.fn()
    const svc = new FileService({ data: { marks: {} }, addLog } as unknown as Store, { onSnapshotChange: vi.fn(), onFilesChange: vi.fn(), runningAgentNames: () => [] })
    await svc.deleteEntry(project, 'node_modules', true)
    expect(addLog.mock.calls.map((c) => c[1].text)).toEqual(['폴더 제거: node_modules']) // 폴더 하나만
    await svc.deleteEntry(project, 'src', true)
    expect(addLog.mock.calls.map((c) => c[1].text)).toEqual(['폴더 제거: node_modules', '폴더 제거: src'])
  })

  it('심볼릭 링크는 가리키는 대상 종류로 보이고, 끊어진 링크·프로젝트 밖 폴더는 펼치지 않는다', async () => {
    write('real/inner.txt')
    write('file.txt')
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'agentspace-outside-'))
    fs.writeFileSync(path.join(outside, 'secret.txt'), 's')
    try {
      fs.symlinkSync(path.join(project, 'real'), path.join(project, 'linkdir'), 'junction')
      fs.symlinkSync(path.join(project, 'file.txt'), path.join(project, 'linkfile.txt'), 'file')
      fs.symlinkSync(outside, path.join(project, 'ext'), 'junction')
    } catch {
      fs.rmSync(outside, { recursive: true, force: true })
      return // 링크를 만들 권한이 없는 환경
    }
    const tree = await service.tree(project)
    const byName = Object.fromEntries(tree.map((n) => [n.name, n]))
    expect(byName.linkdir.isDir).toBe(true)
    expect(names(byName.linkdir.children ?? [])).toEqual(['inner.txt'])
    expect(byName['linkfile.txt'].isDir).toBe(false)
    expect(byName.ext.isDir).toBe(true)
    expect(byName.ext.children).toEqual([])
    fs.rmSync(outside, { recursive: true, force: true })
  })
})
