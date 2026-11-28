import type { FileNode } from '../shared/types'

/** 지연 폴더(lazy)의 읽어 둔 내용(kids[rel])을 트리에 붙인다. 아직 읽지 않았으면 그대로 둔다 */
export function graftLazy(nodes: FileNode[], kids: Readonly<Record<string, FileNode[]>>): FileNode[] {
  return nodes.map((n) => {
    if (!n.isDir) return n
    if (n.lazy && kids[n.rel]) return { ...n, children: graftLazy(kids[n.rel], kids) }
    return n.children ? { ...n, children: graftLazy(n.children, kids) } : n
  })
}

/** 펼쳐져 있는데 아직 읽지 않은 지연 폴더들 */
export function pendingLazy(nodes: FileNode[], expanded: ReadonlySet<string>, kids: Readonly<Record<string, FileNode[]>>): string[] {
  const out: string[] = []
  const walk = (list: FileNode[]): void => {
    for (const n of list) {
      if (!n.isDir) continue
      if (n.lazy && expanded.has(n.rel) && !kids[n.rel]) out.push(n.rel)
      walk(n.children ?? [])
    }
  }
  walk(nodes)
  return out
}
