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

  it('out·dist 같은 이름의 폴더·파일도 보이고 node_modules·.git 폴더만 숨긴다', async () => {
    write('dist/a.js')
    write('src/out/b.ts')
    write('out', 'file named out')
    write('node_modules/x/y.js')
    write('.git/config')
    write('.cache/c')
    const tree = await service.tree(project)
    expect(names(tree).sort()).toEqual(['.cache', 'dist', 'out', 'src'])
    expect(names(tree.find((n) => n.name === 'src')?.children ?? [])).toEqual(['out'])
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
