import type { MarkRecord } from './store'

type LastWork = { agentName: string; at: number }

function prune(records: Record<string, MarkRecord>, rel: string): void {
  const r = records[rel]
  if (!r) return
  if (r.lastWorks && r.lastWorks.length === 0) delete r.lastWorks
  if (Object.keys(r).length === 0) delete records[rel]
}

/**
 * 에이전트당 '마지막 작업' 위치를 프로젝트 내 1곳으로 정리한다.
 * 예전 형식(lastWork)은 lastWorks로 옮기고, 같은 에이전트가 여러 파일에 있으면 가장 최근 것만 남기며, 빈 레코드는 지운다.
 */
export function normalizeMarks(records: Record<string, MarkRecord>): void {
  const latest = new Map<string, { rel: string; at: number }>()
  for (const [rel, r] of Object.entries(records)) {
    const items = [...(r.lastWorks ?? []), ...(r.lastWork ? [r.lastWork] : [])]
    for (const w of items) {
      const cur = latest.get(w.agentName)
      if (!cur || w.at >= cur.at) latest.set(w.agentName, { rel, at: w.at })
    }
    delete r.lastWork
    delete r.lastWorks
  }
  for (const [agentName, { rel, at }] of latest) {
    const r = records[rel]
    ;(r.lastWorks ??= []).push({ agentName, at })
  }
  for (const r of Object.values(records)) r.lastWorks?.sort((a, b) => a.at - b.at)
  for (const rel of Object.keys(records)) prune(records, rel)
}

/** 에이전트의 마지막 작업 위치를 rel로 옮긴다(다른 파일의 같은 에이전트 기록은 제거) */
export function setLastWork(records: Record<string, MarkRecord>, rel: string, agentName: string, at: number): void {
  for (const other of Object.keys(records)) {
    if (other === rel) continue
    const r = records[other]
    if (r.lastWorks) r.lastWorks = r.lastWorks.filter((w) => w.agentName !== agentName)
    prune(records, other)
  }
  const record = (records[rel] ??= {})
  const list: LastWork[] = (record.lastWorks ?? []).filter((w) => w.agentName !== agentName)
  list.push({ agentName, at })
  record.lastWorks = list
}
