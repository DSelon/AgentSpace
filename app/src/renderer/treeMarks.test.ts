import { describe, expect, it } from 'vitest'
import type { FileMark, FileNode } from '../shared/types'
import { lastMarkRows, latestMarkUnder } from './treeMarks'

const file = (rel: string): FileNode => ({ name: rel.split('/').pop()!, rel, isDir: false })
const dir = (rel: string, children: FileNode[]): FileNode => ({ name: rel.split('/').pop()!, rel, isDir: true, children })
const mark = (agentName: string, at: number): FileMark => ({ workers: [], lasts: [{ agentName, at }] })

const tree: FileNode[] = [dir('src', [dir('src/ui', [file('src/ui/a.ts')]), file('src/b.ts')]), file('c.ts')]

describe('lastMarkRows', () => {
  it('펼쳐진 경로에서는 파일 행에 표시한다', () => {
    const rows = lastMarkRows(tree, new Set(['src', 'src/ui']), { 'src/ui/a.ts': mark('A', 1), 'c.ts': mark('B', 2) })
    expect([...rows.keys()].sort()).toEqual(['c.ts', 'src/ui/a.ts'])
  })

  it('접힌 폴더 조상이 있으면 가장 바깥 접힌 폴더 행에 표시한다', () => {
    const marks = { 'src/ui/a.ts': mark('A', 1) }
    expect([...lastMarkRows(tree, new Set(), marks).keys()]).toEqual(['src'])
    expect([...lastMarkRows(tree, new Set(['src']), marks).keys()]).toEqual(['src/ui'])
    expect([...lastMarkRows(tree, new Set(['src', 'src/ui']), marks).keys()]).toEqual(['src/ui/a.ts'])
  })

  it('접힌 폴더에 여러 파일이 있으면 에이전트별로 합치고 최신 파일을 가리킨다', () => {
    const rows = lastMarkRows(tree, new Set(), { 'src/ui/a.ts': mark('A', 1), 'src/b.ts': mark('B', 3) })
    expect(rows.get('src')).toEqual([
      { agentName: 'A', at: 1, rel: 'src/ui/a.ts' },
      { agentName: 'B', at: 3, rel: 'src/b.ts' }
    ])
  })

  it('lasts가 비었거나 마크가 없으면 표시하지 않는다', () => {
    expect(lastMarkRows(tree, new Set(), { 'c.ts': { workers: [{ agentName: 'A' }], lasts: [] } }).size).toBe(0)
  })
  it('같은 에이전트의 서브에이전트는 별도 행 항목으로 묶는다', () => {
    const marks = { 'src/b.ts': { workers: [], lasts: [{ agentName: 'A', at: 1 }, { agentName: 'A', sub: 'Explore', at: 2 }] } }
    const rows = lastMarkRows([{ name: 'src', rel: 'src', isDir: true, children: [{ name: 'b.ts', rel: 'src/b.ts', isDir: false }] }], new Set(['src']), marks)
    expect(rows.get('src/b.ts')).toEqual([{ agentName: 'A', at: 1, rel: 'src/b.ts' }, { agentName: 'A', sub: 'Explore', at: 2, rel: 'src/b.ts' }])
  })
})

describe('latestMarkUnder', () => {
  const m = (by: string, at: number): FileMark => ({ workers: [], lasts: [], lastBy: by, lastAt: at })
  it('중첩 하위 전체 중 가장 최근 1건을 고른다', () => {
    const marks = { 'src/ui/a.ts': m('Wo', 9), 'src/b.ts': m('B', 5), 'c.ts': m('C', 99) }
    expect(latestMarkUnder(tree[0], marks)).toBe(marks['src/ui/a.ts'])
    expect(latestMarkUnder(tree[0].children![0], marks)).toBe(marks['src/ui/a.ts'])
  })
  it('폴더 자신의 마크도 후보이고, 수정 기록이 없으면 undefined', () => {
    const marks = { src: m('A', 10), 'src/b.ts': m('B', 5) }
    expect(latestMarkUnder(tree[0], marks)).toBe(marks.src)
    expect(latestMarkUnder(tree[0], { c: m('A', 1) })).toBeUndefined()
  })
})

describe('lastMarkRows 폴더 자신의 표시', () => {
  it('폴더의 마지막 작업은 그 폴더 행에, 접힌 폴더 안이면 가장 바깥 접힌 폴더 행에 쓴다', () => {
    expect([...lastMarkRows(tree, new Set(['src']), { 'src/ui': mark('A', 1) }).keys()]).toEqual(['src/ui'])
    expect([...lastMarkRows(tree, new Set(), { 'src/ui': mark('A', 1) }).keys()]).toEqual(['src'])
    expect(lastMarkRows(tree, new Set(['src']), { src: mark('A', 1) }).get('src')).toEqual([{ agentName: 'A', at: 1, rel: 'src' }])
  })
})
