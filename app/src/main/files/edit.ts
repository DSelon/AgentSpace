import fs from 'node:fs'
import path from 'node:path'
import { copyName, resolveInside, validateEntryName } from '../../core/paths'
import type { Actor } from '../../shared/types'
import { removeSafe } from '../safeRemove'
import type { ChangeLog, FileServiceHooks } from './changes'
import { assertRealInside } from './realPath'
import { entriesUnder } from './tree'

const USER: Actor = { agentName: '사용자' }

function exists(abs: string): boolean {
  return fs.lstatSync(abs, { throwIfNoEntry: false }) !== undefined
}

async function entryAbs(project: string, rel: string, notRoot = false): Promise<string> {
  if (notRoot && !rel) throw new Error('프로젝트 폴더 자체는 바꿀 수 없습니다.')
  const abs = resolveInside(project, rel)
  await assertRealInside(project, abs)
  return abs
}

/** 사용자가 앱에서 한 파일 변경(저장, 만들기, 이름 바꾸기, 이동·복사, 삭제). 활동 로그에는 '사용자'로 남는다 */
export class FileEditor {
  constructor(
    private changes: ChangeLog,
    private hooks: FileServiceHooks
  ) {}

  /** 앱 편집기에서 저장. 활동 로그에는 에이전트 대신 '사용자'로 기록한다. */
  async write(project: string, rel: string, content: string): Promise<void> {
    const abs = resolveInside(project, rel)
    await assertRealInside(project, abs)
    const existed = fs.existsSync(abs)
    this.changes.suppress(rel)
    await fs.promises.mkdir(path.dirname(abs), { recursive: true })
    await fs.promises.writeFile(abs, content, 'utf-8')
    this.changes.suppress(rel)
    this.changes.record(project, rel, existed ? 'file_modified' : 'file_created', USER)
    this.hooks.onFilesChange()
  }

  async create(project: string, parentRel: string, name: string, isDir: boolean): Promise<string> {
    const invalid = validateEntryName(name)
    if (invalid) throw new Error(invalid)
    const rel = parentRel ? `${parentRel}/${name}` : name
    const abs = await entryAbs(project, rel)
    if (exists(abs)) throw new Error(`'${name}' 이름이 이미 있습니다.`)
    this.changes.suppress(rel)
    if (isDir) {
      await fs.promises.mkdir(abs)
      this.changes.record(project, rel, 'folder_created', USER)
    } else {
      await fs.promises.writeFile(abs, '', { flag: 'wx' })
      this.changes.record(project, rel, 'file_created', USER)
    }
    this.hooks.onFilesChange()
    return rel
  }

  async rename(project: string, rel: string, name: string): Promise<string> {
    const invalid = validateEntryName(name)
    if (invalid) throw new Error(invalid)
    const abs = await entryAbs(project, rel, true)
    const dir = path.posix.dirname(rel)
    const destRel = dir === '.' ? name : `${dir}/${name}`
    const destAbs = await entryAbs(project, destRel)
    // Windows는 대소문자만 바꾸는 이름 변경이 같은 파일을 가리키므로 허용한다
    if (exists(destAbs) && destAbs.toLowerCase() !== abs.toLowerCase()) throw new Error(`'${name}' 이름이 이미 있습니다.`)
    await this.relocate(project, rel, destRel, abs, destAbs, (from, to) => fs.promises.rename(from, to))
    return destRel
  }

  /** srcRel을 destDirRel 폴더 안으로 옮기거나(move) 복사한다. 같은 이름이 있으면 덮어쓰지 않고 ' 복사' 접미를 붙인다 */
  async paste(project: string, srcRel: string, destDirRel: string, move: boolean): Promise<string> {
    const srcAbs = await entryAbs(project, srcRel, true)
    const dirAbs = await entryAbs(project, destDirRel)
    const srcStat = await fs.promises.lstat(srcAbs)
    if (!(await fs.promises.stat(dirAbs)).isDirectory()) throw new Error('붙여넣을 위치가 폴더가 아닙니다.')
    if (srcStat.isDirectory() && (destDirRel === srcRel || destDirRel.startsWith(srcRel + '/'))) throw new Error('폴더를 자기 자신 안으로 옮기거나 복사할 수 없습니다.')
    const name = path.posix.basename(srcRel)
    const sameDir = (path.posix.dirname(srcRel) === '.' ? '' : path.posix.dirname(srcRel)) === destDirRel
    if (move && sameDir) return srcRel
    const finalName = exists(path.join(dirAbs, name)) ? copyName(name, srcStat.isDirectory(), (c) => exists(path.join(dirAbs, c))) : name
    const destRel = destDirRel ? `${destDirRel}/${finalName}` : finalName
    const destAbs = path.join(dirAbs, finalName)
    if (move) await this.relocate(project, srcRel, destRel, srcAbs, destAbs, (from, to) => fs.promises.rename(from, to))
    else await this.relocate(project, srcRel, destRel, srcAbs, destAbs, (from, to) => fs.promises.cp(from, to, { recursive: true, errorOnExist: true, force: false }), true)
    return destRel
  }

  /** from을 to로 옮기거나(keepSource가 아니면) 복사하고, 영향 받은 파일을 활동 로그·감시 억제에 반영한다 */
  private async relocate(project: string, srcRel: string, destRel: string, srcAbs: string, destAbs: string, op: (from: string, to: string) => Promise<void>, keepSource = false): Promise<void> {
    const before = entriesUnder(srcAbs, srcRel)
    const isDir = before.dirs.includes(srcRel)
    this.changes.suppress(srcRel)
    this.changes.suppress(destRel)
    for (const f of [...before.files, ...before.dirs]) {
      this.changes.suppress(f)
      this.changes.suppress(destRel + f.slice(srcRel.length))
    }
    await op(srcAbs, destAbs)
    if (isDir) {
      // 폴더는 폴더 하나로만 기록한다(안의 파일마다 기록하면 로그가 같은 일로 가득 찬다)
      if (!keepSource) this.changes.record(project, srcRel, 'folder_removed', USER)
      this.changes.record(project, destRel, 'folder_created', USER)
      this.changes.track(project, before.files.map((f) => destRel + f.slice(srcRel.length)), before.dirs.map((d) => destRel + d.slice(srcRel.length)))
    } else {
      if (!keepSource) for (const f of before.files) this.changes.record(project, f, 'file_removed', USER)
      for (const f of before.files) this.changes.record(project, destRel + f.slice(srcRel.length), 'file_created', USER)
    }
    this.hooks.onFilesChange()
  }

  async remove(project: string, rel: string, permanent: boolean): Promise<void> {
    const abs = await entryAbs(project, rel, true)
    if (!exists(abs)) throw new Error('이미 없는 항목입니다.')
    const before = entriesUnder(abs, rel)
    const isDir = before.dirs.includes(rel)
    this.changes.suppress(rel)
    for (const f of [...before.files, ...before.dirs]) this.changes.suppress(f)
    if (permanent) await removeSafe(abs)
    else {
      if (!this.hooks.trashItem) throw new Error('휴지통을 사용할 수 없습니다.')
      await this.hooks.trashItem(abs)
    }
    if (isDir) this.changes.record(project, rel, 'folder_removed', USER)
    else for (const f of before.files) this.changes.record(project, f, 'file_removed', USER)
    this.hooks.onFilesChange()
  }
}
