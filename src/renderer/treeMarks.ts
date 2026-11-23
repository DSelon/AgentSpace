import { actorKey } from '../core/actor'
import type { FileMark, FileNode } from '../shared/types'

export interface LastEntry {
  agentName: string
  /** 서브에이전트가 한 작업이면 그 이름 */
  sub?: string
  at: number
  /** 실제 마지막 작업 파일 */
  rel: string
}

/**
 * 파일의 '마지막 작업' 초상화를 표시할 행을 계산한다.
 * 접힌 폴더 조상이 있으면 가장 바깥 접힌 폴더 행, 없으면 파일 행. 키는 행의 rel.
 */
export function lastMarkRows(tree: FileNode[], expanded: ReadonlySet<string>, marks: Record<string, FileMark>): Map<string, LastEntry[]> {
  const rows = new Map<string, Map<string, LastEntry>>()
  const walk = (nodes: FileNode[], collapsed: string | undefined): void => {
    for (const n of nodes) {
      if (n.isDir) {
        walk(n.children ?? [], collapsed ?? (expanded.has(n.rel) ? undefined : n.rel))
        continue
      }
      const lasts = marks[n.rel]?.lasts
      if (!lasts?.length) continue
      const key = collapsed ?? n.rel
      const byAgent = rows.get(key) ?? new Map<string, LastEntry>()
      for (const l of lasts) {
        const key = actorKey(l)
        const cur = byAgent.get(key)
        if (!cur || l.at >= cur.at) byAgent.set(key, { agentName: l.agentName, ...(l.sub === undefined ? {} : { sub: l.sub }), at: l.at, rel: n.rel })
      }
      rows.set(key, byAgent)
    }
  }
  walk(tree, undefined)
  const result = new Map<string, LastEntry[]>()
  for (const [key, byAgent] of rows) result.set(key, [...byAgent.values()].sort((a, b) => a.at - b.at))
  return result
}
