import type { FileMark } from '../shared/types'
import { ChangeLog, type FileServiceHooks } from './files/changes'
import { FileEditor } from './files/edit'
import { fileSize, mediaPath, read, readChatImage, readImage, readImageFile, resolveFileLinks } from './files/read'
import { FileToolTracker } from './files/toolTracker'
import { children, tree } from './files/tree'
import { ProjectWatcher } from './files/watch'
import type { Store } from './store'

/** 파일 기능의 공개 창구. 읽기·트리는 상태가 없는 함수이고, 편집·도구 추적·감시는 변경 기록(ChangeLog) 하나를 함께 쓴다 */
export class FileService {
  readonly tree = tree
  readonly children = children
  readonly read = read
  readonly fileSize = fileSize
  readonly mediaPath = mediaPath
  readonly readImage = readImage
  readonly readChatImage = readChatImage
  readonly readImageFile = readImageFile
  readonly resolveFileLinks = resolveFileLinks

  private editor: FileEditor
  private tools: FileToolTracker
  private watcher: ProjectWatcher

  constructor(store: Store, hooks: FileServiceHooks) {
    const changes = new ChangeLog(store, hooks)
    this.editor = new FileEditor(changes, hooks)
    this.tools = new FileToolTracker(store, changes, hooks)
    this.watcher = new ProjectWatcher(changes, hooks, (project) => this.tools.recentActors(project))
  }

  // ---------- 사용자 편집(files/edit.ts) ----------

  write(project: string, rel: string, content: string): Promise<void> {
    return this.editor.write(project, rel, content)
  }

  createEntry(project: string, parentRel: string, name: string, isDir: boolean): Promise<string> {
    return this.editor.create(project, parentRel, name, isDir)
  }

  renameEntry(project: string, rel: string, name: string): Promise<string> {
    return this.editor.rename(project, rel, name)
  }

  pasteEntry(project: string, srcRel: string, destDirRel: string, move: boolean): Promise<string> {
    return this.editor.paste(project, srcRel, destDirRel, move)
  }

  deleteEntry(project: string, rel: string, permanent: boolean): Promise<void> {
    return this.editor.remove(project, rel, permanent)
  }

  // ---------- 에이전트 도구 추적(files/toolTracker.ts) ----------

  marks(project: string): Record<string, FileMark> {
    return this.tools.marks(project)
  }

  onToolStart(project: string, agent: { id: string; name: string }, toolName: string, toolInput: unknown, toolUseId: string, subId?: string): void {
    this.tools.onToolStart(project, agent, toolName, toolInput, toolUseId, subId)
  }

  onToolEnd(toolUseId: string, ok: boolean): void {
    this.tools.onToolEnd(toolUseId, ok)
  }

  clearAgent(agentId: string, keepSubs?: ReadonlySet<string>): void {
    this.tools.clearAgent(agentId, keepSubs)
  }

  // ---------- 변경 감시(files/watch.ts) ----------

  startWatch(project: string): Promise<void> {
    return this.watcher.start(project)
  }

  stopWatch(): void {
    this.watcher.stop()
  }
}
