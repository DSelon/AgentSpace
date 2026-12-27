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

/** 폴더 자신과 하위 전체(중첩 포함) 중 수정 시각이 가장 최근인 마크 1건. 없으면 undefined */
export function latestMarkUnder(dir: FileNode, marks: Record<string, FileMark>): FileMark | undefined {
  let best: FileMark | undefined
  const visit = (n: FileNode): void => {
    const m = marks[n.rel]
    if (m?.lastBy !== undefined && m.lastAt !== undefined && (!best || m.lastAt > best.lastAt!)) best = m
    for (const c of n.children ?? []) visit(c)
  }
  visit(dir)
  return best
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
        // 폴더 자신의 마지막 작업(생성·이름 변경)도 파일처럼 그 행(접힌 폴더 안이면 가장 바깥 접힌 폴더 행)에 쓴다
        add(n.rel, collapsed)
        walk(n.children ?? [], collapsed ?? (expanded.has(n.rel) ? undefined : n.rel))
        continue
      }
      add(n.rel, collapsed)
    }
  }
  const add = (rel: string, collapsed: string | undefined): void => {
    const lasts = marks[rel]?.lasts
    if (!lasts?.length) return
    const row = collapsed ?? rel
    const byAgent = rows.get(row) ?? new Map<string, LastEntry>()
    for (const l of lasts) {
      const key = actorKey(l)
      const cur = byAgent.get(key)
      if (!cur || l.at >= cur.at) byAgent.set(key, { agentName: l.agentName, ...(l.sub === undefined ? {} : { sub: l.sub }), at: l.at, rel })
    }
    rows.set(row, byAgent)
  }
  walk(tree, undefined)
  const result = new Map<string, LastEntry[]>()
  for (const [key, byAgent] of rows) result.set(key, [...byAgent.values()].sort((a, b) => a.at - b.at))
  return result
}
