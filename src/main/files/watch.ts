import fs from 'node:fs'
import path from 'node:path'
import { attributeActor } from '../../core/actor'
import { isIgnoredRel } from '../../core/paths'
import type { Actor, FileNode } from '../../shared/types'
import type { ChangeLog, FileServiceHooks } from './changes'
import { entriesUnder, tree } from './tree'

const DEBOUNCE_MS = 300

/** 프로젝트 폴더를 감시해 도구 호출로 알 수 없는 생성·수정·제거(Bash, 외부 프로그램)를 기록한다. 누가 했는지는 실행 중·최근 도구 호출로 추정한다 */
export class ProjectWatcher {
  private watcher: fs.FSWatcher | undefined
  private debounce = new Map<string, NodeJS.Timeout>()

  constructor(
    private changes: ChangeLog,
    private hooks: FileServiceHooks,
    /** 최근에 도구를 쓴 에이전트·서브에이전트(오래된 순) */
    private recentActors: (project: string) => Actor[]
  ) {}

  stop(): void {
    this.watcher?.close()
    this.watcher = undefined
    this.changes.root = undefined
    this.changes.files.clear()
    this.changes.dirs.clear()
    for (const t of this.debounce.values()) clearTimeout(t)
    this.debounce.clear()
  }

  async start(project: string): Promise<void> {
    if (this.changes.root === project) return
    this.stop()
    this.changes.root = project
    const known = new Set<string>()
    const knownDirs = new Set<string>()
    const collect = (nodes: FileNode[]): void => {
      for (const n of nodes) {
        if (n.isDir) {
          knownDirs.add(n.rel)
          collect(n.children ?? [])
        } else known.add(n.rel)
      }
    }
    collect(await tree(project))
    if (this.changes.root !== project) return // 스캔 중 프로젝트가 바뀜
    this.changes.files = known
    this.changes.dirs = knownDirs
    try {
      this.watcher = fs.watch(project, { recursive: true }, (_event, filename) => {
        if (!filename) return
        const rel = String(filename).split(path.sep).join('/')
        if (isIgnoredRel(rel)) return
        clearTimeout(this.debounce.get(rel))
        this.debounce.set(
          rel,
          setTimeout(() => {
            this.debounce.delete(rel)
            void this.evaluate(project, rel)
          }, DEBOUNCE_MS)
        )
      })
      this.watcher.on('error', () => this.stop())
    } catch {
      this.watcher = undefined // 감시를 지원하지 않으면 도구 호출 기반 기록만 동작
    }
  }

  private async evaluate(project: string, rel: string): Promise<void> {
    if (this.changes.root !== project) return
    let stat: fs.Stats | undefined
    try {
      stat = await fs.promises.stat(path.join(project, rel))
    } catch {
      stat = undefined
    }
    const suppressed = (r: string): boolean => this.changes.isSuppressed(r)
    const actor = (): Actor => attributeActor(this.hooks.runningAgentNames(project), this.recentActors(project), this.hooks.runningSubagents?.(project))

    if (stat) {
      // 새로 생긴 폴더(빈 폴더 포함)와 그 안에서 처음 보이는 상위 폴더들. 가장 위의 새 폴더 하나만 기록한다
      const dirs = stat.isDirectory() ? [...rel.split('/').slice(0, -1).map((_, i, a) => a.slice(0, i + 1).join('/')), rel] : rel.split('/').slice(0, -1).map((_, i, a) => a.slice(0, i + 1).join('/'))
      const fresh = dirs.filter((d) => d !== '' && !this.changes.dirs.has(d))
      if (fresh.length > 0) {
        for (const d of fresh) this.changes.dirs.add(d)
        // 새 폴더 안에 이미 있는 하위 폴더도 함께 등록한다(한 번에 만든 중첩 폴더는 가장 위 하나로 기록)
        for (const d of entriesUnder(path.join(project, fresh[0]), fresh[0]).dirs) this.changes.dirs.add(d)
        // 이미 알던 파일이 고쳐진 것뿐이면(트리 한도로 폴더를 못 읽어 둔 경우) 새 폴더로 보지 않는다
        if (!suppressed(fresh[0]) && (stat.isDirectory() || !this.changes.files.has(rel))) {
          this.changes.record(project, fresh[0], 'folder_created', actor())
          this.hooks.onFilesChange()
        }
      }
    }
    if (stat?.isFile()) {
      const isNew = !this.changes.files.has(rel)
      this.changes.files.add(rel)
      if (suppressed(rel)) return
      this.changes.record(project, rel, isNew ? 'file_created' : 'file_modified', actor())
      this.hooks.onFilesChange()
    } else if (!stat) {
      // 안쪽 항목의 사라짐이 먼저 와도 가장 위에서 사라진 폴더 하나로 모아 기록한다(폴더 제거를 파일마다 남기지 않는다)
      const parts = rel.split('/')
      let top = rel
      for (let i = 1; i < parts.length; i++) {
        const up = parts.slice(0, i).join('/')
        if (this.changes.dirs.has(up) && !fs.existsSync(path.join(project, up))) {
          top = up
          break
        }
      }
      const inTop = (k: string): boolean => k === top || k.startsWith(top + '/')
      const files = [...this.changes.files].filter(inTop)
      const dirs = [...this.changes.dirs].filter(inTop)
      for (const k of files) this.changes.files.delete(k)
      for (const k of dirs) this.changes.dirs.delete(k)
      if (files.length === 0 && dirs.length === 0) return
      // 폴더가 사라지면 비어 있었어도 트리를 다시 읽어야 한다(예전에는 파일이 있을 때만 알렸다)
      if (suppressed(top) || suppressed(rel)) return
      if (dirs.includes(top)) {
        this.changes.record(project, top, 'folder_removed', actor())
      } else {
        for (const k of files) this.changes.record(project, k, 'file_removed', actor())
      }
      this.hooks.onFilesChange()
    }
  }
}
