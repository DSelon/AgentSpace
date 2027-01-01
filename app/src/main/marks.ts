import { actorKey, actorOf, sameActor } from '../core/actor'
import type { Actor } from '../shared/types'
import type { MarkRecord } from './store'

type LastWork = Actor & { at: number }

function prune(records: Record<string, MarkRecord>, rel: string): void {
  const r = records[rel]
  if (!r) return
  if (r.lastWorks && r.lastWorks.length === 0) delete r.lastWorks
  if (Object.keys(r).length === 0) delete records[rel]
}

/**
 * 작업 주체(에이전트 또는 그 서브에이전트)당 '마지막 작업' 위치를 프로젝트 내 1곳으로 정리한다.
 * 예전 형식(lastWork)은 lastWorks로 옮기고, 같은 주체가 여러 파일에 있으면 가장 최근 것만 남기며, 빈 레코드는 지운다.
 */
export function normalizeMarks(records: Record<string, MarkRecord>): void {
  const latest = new Map<string, { rel: string; w: LastWork }>()
  for (const [rel, r] of Object.entries(records)) {
    const items = [...(r.lastWorks ?? []), ...(r.lastWork ? [r.lastWork] : [])]
    for (const w of items) {
      const key = actorKey(w)
      const cur = latest.get(key)
      if (!cur || w.at >= cur.w.at) latest.set(key, { rel, w })
    }
    delete r.lastWork
    delete r.lastWorks
  }
  for (const { rel, w } of latest.values()) {
    const r = records[rel]
    ;(r.lastWorks ??= []).push({ ...actorOf(w), at: w.at })
  }
  for (const r of Object.values(records)) r.lastWorks?.sort((a, b) => a.at - b.at)
  for (const rel of Object.keys(records)) prune(records, rel)
}

/** 작업 주체의 마지막 작업 위치를 rel로 옮긴다(다른 파일의 같은 주체 기록은 제거. 같은 이름의 id 없는 예전 기록 포함) */
export function setLastWork(records: Record<string, MarkRecord>, rel: string, actor: Actor, at: number): void {
  for (const other of Object.keys(records)) {
    if (other === rel) continue
    const r = records[other]
    if (r.lastWorks) r.lastWorks = r.lastWorks.filter((w) => !sameActor(w, actor))
    prune(records, other)
  }
  const record = (records[rel] ??= {})
  const list: LastWork[] = (record.lastWorks ?? []).filter((w) => !sameActor(w, actor))
  list.push({ ...actorOf(actor), at })
  record.lastWorks = list
}
