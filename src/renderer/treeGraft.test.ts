import { describe, expect, it } from 'vitest'
import type { FileNode } from '../shared/types'
import { graftLazy, pendingLazy } from './treeGraft'

const base: FileNode[] = [
  { name: 'node_modules', rel: 'node_modules', isDir: true, lazy: true },
  { name: 'src', rel: 'src', isDir: true, children: [{ name: 'a.ts', rel: 'src/a.ts', isDir: false }] }
]
const kids: Record<string, FileNode[]> = {
  node_modules: [{ name: 'x', rel: 'node_modules/x', isDir: true, lazy: true }],
  'node_modules/x': [{ name: 'i.js', rel: 'node_modules/x/i.js', isDir: false }]
}

describe('graftLazy', () => {
  it('읽어 둔 지연 폴더의 내용을 중첩해서 붙이고 나머지는 그대로 둔다', () => {
    const t = graftLazy(base, kids)
    expect(t[0].children?.[0].children?.[0].name).toBe('i.js')
    expect(t[1].children?.[0].name).toBe('a.ts')
    expect(graftLazy(base, {})[0].children).toBeUndefined()
  })
})

describe('pendingLazy', () => {
  it('펼쳐졌지만 읽지 않은 지연 폴더만 돌려준다(중첩 포함)', () => {
    expect(pendingLazy(base, new Set(), {})).toEqual([])
    expect(pendingLazy(base, new Set(['node_modules']), {})).toEqual(['node_modules'])
    const grafted = graftLazy(base, { node_modules: kids.node_modules })
    expect(pendingLazy(grafted, new Set(['node_modules', 'node_modules/x']), { node_modules: kids.node_modules })).toEqual(['node_modules/x'])
  })
})
