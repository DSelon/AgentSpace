import fs from 'node:fs'
import path from 'node:path'
import { isSubagentCall } from '../../core/bridgeTools'
import { actorKey, actorOf, sameActor } from '../../core/actor'
import { extractBashFolderTargets, extractToolTarget } from '../../core/fileTools'
import type { Actor, FileMark } from '../../shared/types'
import { normalizeMarks, setLastWork } from '../marks'
import type { Store } from '../store'
import type { ChangeLog, FileServiceHooks } from './changes'
import { trackedRel } from './realPath'

/** 도구를 마지막으로 호출한 뒤 이 시간 안에 감시기가 잡은 변경은 그 에이전트가 한 것으로 본다(실행이 이미 끝났어도) */
const RECENT_MS = 5000
/** 서브에이전트를 띄우거나 기다리는 호출(내장 Agent·Task, 앱의 run_subagent·wait_subagent) */
const isSubagentLaunch = (toolName: string): boolean => toolName === 'Agent' || toolName === 'Task' || isSubagentCall(toolName)
/** 도구 호출이 끝나도 '작업 중' 표시를 최소 이만큼은 유지한다(읽기는 수 ms에 끝나 상태 알림(80ms 병합)에 잡히지 않기 때문) */
const MIN_SHOW_MS = 1500

interface PendingTool {
  project: string
  rel: string
  access: 'read' | 'write'
  existed: boolean
  agentId: string
  agentName: string
  /** 서브에이전트 안의 호출이면 그 서브에이전트 이름 */
  sub?: string
  subId?: string
  startedAt: number
  /** 호출은 끝났지만 최소 표시 시간 때문에 표시만 남아 있는 상태 */
  ended?: boolean
  /** Bash 명령이 건드리는 폴더. 표시만 하고 생성·제거 기록은 감시기가 남긴다 */
  folder?: boolean
}

function pendingActor(p: PendingTool): Actor {
  return actorOf(p)
}

/** 에이전트 도구 호출로 파일별 '작업 중'·'마지막 작업' 표시를 만들고, 쓰기 도구가 바꾼 파일을 기록한다 */
export class FileToolTracker {
  private pending = new Map<string, PendingTool>()
  /** 모든 도구 호출(파일 대상 아님 포함)의 호출자와 프로젝트: 호출 id → 호출자 */
  private callers = new Map<string, { project: string; actor: Actor }>()
  /** 프로젝트별로 에이전트·서브에이전트가 마지막으로 도구를 호출하거나 끝낸 시각(actorKey → 주체, ms) */
  private lastTool = new Map<string, Map<string, { actor: Actor; at: number }>>()

  constructor(
    private store: Store,
    private changes: ChangeLog,
    private hooks: FileServiceHooks
  ) {}

  /** 파일별 표시 정보: 작업 중인 에이전트(진행 중인 도구 호출 기준)와 마지막 수정자/시각 */
  marks(project: string): Record<string, FileMark> {
    const result: Record<string, FileMark> = {}
    const records = this.store.data.marks[project]
    if (records) normalizeMarks(records)
    for (const [rel, m] of Object.entries(records ?? {})) {
      result[rel] = { workers: [], lastBy: m.lastBy, lastById: m.lastById, lastSub: m.lastSub, lastAt: m.lastAt, lasts: [...(m.lastWorks ?? [])] }
    }
    for (const p of this.pending.values()) {
      if (p.project !== project) continue
      const mark = (result[p.rel] ??= { workers: [], lasts: [] })
      const actor = pendingActor(p)
      if (!mark.workers.some((w) => sameActor(w, actor))) mark.workers.push(actor)
    }
    for (const mark of Object.values(result)) mark.lasts = mark.lasts.filter((l) => !mark.workers.some((w) => sameActor(w, l)))
    return result
  }

  private touch(project: string, actor: Actor): void {
    const m = this.lastTool.get(project) ?? new Map<string, { actor: Actor; at: number }>()
    m.set(actorKey(actor), { actor, at: Date.now() })
    this.lastTool.set(project, m)
  }

  /** 최근 RECENT_MS 안에 도구를 호출했거나 끝낸 에이전트·서브에이전트들 */
  recentActors(project: string): Actor[] {
    const now = Date.now()
    return [...(this.lastTool.get(project)?.values() ?? [])].filter((e) => now - e.at <= RECENT_MS).sort((x, y) => x.at - y.at).map((e) => e.actor)
  }

  /** subId: 서브에이전트 안의 호출이면 그 서브에이전트 id(훅 입력의 agent_id) */
  onToolStart(project: string, agent: { id: string; name: string }, toolName: string, toolInput: unknown, toolUseId: string, subId?: string): void {
    const sub = subId ? (this.hooks.subagentName?.(agent.id, subId) ?? '서브에이전트') : undefined
    const actor = actorOf({ agentName: agent.name, agentId: agent.id, sub })
    if (!isSubagentLaunch(toolName)) {
      // 서브에이전트를 띄운 호출은 부모가 직접 작업한 것이 아니다. 최근 호출로 잡으면 서브가 한 변경이 '알 수 없음'이 된다
      this.callers.set(toolUseId, { project, actor })
      this.touch(project, actor)
    }
    if (toolName === 'Bash') this.startFolderTargets(project, agent, actor, { sub, subId }, toolUseId, toolInput)
    const target = extractToolTarget(toolName, toolInput)
    if (!target) return
    const rel = trackedRel(project, target.path)
    if (rel === undefined) return
    const abs = path.resolve(project, target.path)
    if (target.mustBeFile && !fs.statSync(abs, { throwIfNoEntry: false })?.isFile()) return
    this.pending.set(toolUseId, {
      project,
      rel,
      access: target.access,
      existed: fs.existsSync(abs),
      agentId: agent.id,
      agentName: agent.name,
      sub,
      subId,
      startedAt: Date.now()
    })
    if (target.access === 'write') this.changes.suppress(rel)
    setLastWork((this.store.data.marks[project] ??= {}), rel, actor, Date.now())
    this.hooks.onSnapshotChange()
  }

  /** Bash의 mkdir/rmdir/rm/mv/cp가 건드리는 폴더를 '작업 중'으로 표시한다(생성·제거 기록은 감시기가 남긴다) */
  private startFolderTargets(project: string, agent: { id: string; name: string }, actor: Actor, by: { sub?: string; subId?: string }, toolUseId: string, toolInput: unknown): void {
    const command = typeof toolInput === 'object' && toolInput !== null ? (toolInput as Record<string, unknown>).command : undefined
    let n = 0
    for (const t of extractBashFolderTargets(command)) {
      const abs = path.resolve(project, t.path)
      const isDir = fs.statSync(abs, { throwIfNoEntry: false })?.isDirectory() === true
      if (!isDir && !t.mayNotExist) continue
      const rel = trackedRel(project, abs)
      if (!rel) continue
      this.pending.set(`${toolUseId}#dir${n++}`, { project, rel, access: 'write', existed: isDir, agentId: agent.id, agentName: agent.name, ...by, startedAt: Date.now(), folder: true })
      setLastWork((this.store.data.marks[project] ??= {}), rel, actor, Date.now())
    }
    if (n > 0) this.hooks.onSnapshotChange()
  }

  onToolEnd(toolUseId: string, ok: boolean): void {
    const caller = this.callers.get(toolUseId)
    if (caller) {
      this.callers.delete(toolUseId)
      this.touch(caller.project, caller.actor)
    }
    let folderEnded = false
    for (const [id, f] of this.pending) {
      if (!f.folder || !id.startsWith(`${toolUseId}#dir`) || f.ended) continue
      this.releaseAfterMinShow(id, f)
      folderEnded = true
    }
    if (folderEnded) this.hooks.onSnapshotChange()
    const p = this.pending.get(toolUseId)
    if (!p || p.ended) return
    this.releaseAfterMinShow(toolUseId, p)
    if (p.access === 'read') {
      // 읽기는 파일을 바꾸지 않으므로 이력/로그는 남기지 않는다.
      this.hooks.onSnapshotChange()
      return
    }
    this.changes.suppress(p.rel)
    if (ok) this.changes.record(p.project, p.rel, p.existed ? 'file_modified' : 'file_created', pendingActor(p))
    else this.hooks.onSnapshotChange()
    if (ok) this.hooks.onFilesChange()
  }

  /** 끝난 호출의 표시를 최소 표시 시간이 지난 뒤 해제한다 */
  private releaseAfterMinShow(toolUseId: string, p: PendingTool): void {
    const wait = p.startedAt + MIN_SHOW_MS - Date.now()
    if (wait <= 0) {
      this.pending.delete(toolUseId)
      return
    }
    p.ended = true
    const timer = setTimeout(() => {
      if (this.pending.get(toolUseId) === p) this.pending.delete(toolUseId)
      this.hooks.onSnapshotChange()
    }, wait)
    timer.unref?.()
  }

  /** 에이전트 실행이 끝났을 때 아직 끝나지 않은('작업 중' 그대로 남은) 표시 정리. 최소 표시 중인 것은 그대로 만료된다. */
  clearAgent(agentId: string, keepSubs?: ReadonlySet<string>): void {
    let changed = false
    for (const [id, p] of this.pending) {
      if (p.agentId === agentId && !p.ended && !(p.subId && keepSubs?.has(p.subId))) {
        this.pending.delete(id)
        changed = true
      }
    }
    if (changed) this.hooks.onSnapshotChange()
  }
}
