import { actorOf, isAgentActor } from '../../core/actor'
import type { Actor, ActivityKind } from '../../shared/types'
import { setLastWork } from '../marks'
import type { Store } from '../store'

const SUPPRESS_MS = 2000

const LOG_TEXT: Record<'file_created' | 'file_modified' | 'file_removed' | 'folder_created' | 'folder_removed', string> = {
  file_created: '파일 생성',
  file_modified: '파일 수정',
  file_removed: '파일 제거',
  folder_created: '폴더 생성',
  folder_removed: '폴더 제거'
}

export interface FileServiceHooks {
  /** 상태(활동 로그, 파일 표시)가 바뀌었음 */
  onSnapshotChange(): void
  /** 디렉토리 구조가 바뀌었을 수 있음 */
  onFilesChange(): void
  /** 해당 프로젝트에서 실행 중인 에이전트들(감시기 변경의 주체 추정용) */
  runningAgents(project: string): Actor[]
  /** 해당 프로젝트에서 실행 중인 서브에이전트들(감시기 변경의 주체 추정용). 없으면 서브 단위 추정은 도구 호출 기록만 쓴다 */
  runningSubagents?(project: string): Actor[]
  /** 에이전트(agentId)의 서브에이전트(subId) 표시 이름. 모르면 undefined */
  subagentName?(agentId: string, subId: string): string | undefined
  /** 휴지통으로 보낸다. 없으면 휴지통 삭제는 지원하지 않는다 */
  trashItem?(abs: string): Promise<void>
}

/**
 * 파일 변경을 활동 로그·파일 표시에 기록하고, 감시기(watch.ts)가 같은 변경을 다시 기록하지 않도록 이미 아는 항목과 잠시 무시할 경로를 기억한다.
 * 편집(edit.ts)·도구 추적(toolTracker.ts)·감시가 함께 쓴다.
 */
export class ChangeLog {
  /** 감시 중인 프로젝트 */
  root: string | undefined
  /** 이미 아는 파일 */
  files = new Set<string>()
  /** 이미 아는 폴더(빈 폴더 포함) */
  dirs = new Set<string>()
  private suppressUntil = new Map<string, number>()

  constructor(
    private store: Store,
    private hooks: FileServiceHooks
  ) {}

  /** 우리가 곧 기록할(또는 방금 기록한) 변경: 잠시 동안 감시기가 기록하지 않는다 */
  suppress(rel: string): void {
    this.suppressUntil.set(rel, Date.now() + SUPPRESS_MS)
  }

  isSuppressed(rel: string): boolean {
    return (this.suppressUntil.get(rel) ?? 0) > Date.now()
  }

  /** 감시 중인 프로젝트이면 파일·폴더를 아는 목록에 넣는다(이미 기록한 변경을 감시기가 다시 새 것으로 보지 않게) */
  track(project: string, files: string[], dirs: string[]): void {
    if (this.root !== project) return
    for (const f of files) this.files.add(f)
    for (const d of dirs) this.dirs.add(d)
  }

  /** 변경 하나를 활동 로그에 남기고 마지막 수정자·마지막 작업 위치를 갱신한다 */
  record(project: string, rel: string, kind: ActivityKind, actor: Actor): void {
    if (kind === 'file_created') this.track(project, [rel], [])
    if (kind === 'folder_created') this.track(project, [], [rel])
    if (kind === 'file_removed' || kind === 'folder_removed') {
      delete this.store.data.marks[project]?.[rel]
      if (kind === 'folder_removed') this.dropMarksUnder(project, rel)
    } else {
      const rec = { ...this.store.data.marks[project]?.[rel], lastBy: actor.agentName, lastAt: Date.now() }
      if (actor.agentId === undefined) delete rec.lastById
      else rec.lastById = actor.agentId
      if (actor.sub === undefined) delete rec.lastSub
      else rec.lastSub = actor.sub
      ;(this.store.data.marks[project] ??= {})[rel] = rec
      // Bash 등 훅이 대상 파일을 모르는 도구의 변경도 그 에이전트의 마지막 작업 위치로 남긴다
      if (isAgentActor(actor.agentName)) setLastWork(this.store.data.marks[project], rel, actor, Date.now())
    }
    const label = LOG_TEXT[kind as keyof typeof LOG_TEXT]
    this.store.addLog(project, { kind, text: `${label}: ${rel}`, ...actorOf(actor) })
    this.hooks.onSnapshotChange()
  }

  /** 폴더가 사라지면 안쪽 파일·폴더의 표시도 함께 지운다(기록은 폴더 하나만 남긴다) */
  private dropMarksUnder(project: string, rel: string): void {
    const marks = this.store.data.marks[project]
    if (marks) for (const k of Object.keys(marks)) if (k.startsWith(rel + '/')) delete marks[k]
  }
}
