import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { actorKey, attributeActor, isAgentActor } from '../core/actor'
import { extractBashFolderTargets, extractToolTarget } from '../core/fileTools'
import { copyName, fileLinkCandidates, isHeavyDirName, isHeavyRel, isIgnoredRel, isInside, resolveImageRel, resolveInside, toProjectRel, validateEntryName } from '../core/paths'
import type { Actor, ActivityKind, FileMark, FileNode, FileReadResult } from '../shared/types'
import { normalizeMarks, setLastWork } from './marks'
import type { Store } from './store'
import { removeSafe } from './safeRemove'

const MAX_READ_BYTES = 2 * 1024 * 1024
const MAX_TREE_ENTRIES = 5000
const MAX_IMAGE_BYTES = 8 * 1024 * 1024
const MAX_GENERATED_IMAGE_BYTES = 20 * 1024 * 1024
const MAX_LINK_TARGETS = 500
const MAX_LINK_LENGTH = 1024
const IMAGE_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.bmp': 'image/bmp'
}
const SUPPRESS_MS = 2000
const DEBOUNCE_MS = 300
/** 도구를 마지막으로 호출한 뒤 이 시간 안에 감시기가 잡은 변경은 그 에이전트가 한 것으로 본다(실행이 이미 끝났어도) */
const RECENT_MS = 5000
const isSubagentLaunch = (toolName: string): boolean => toolName === 'Agent' || toolName === 'Task'
/** 도구 호출이 끝나도 '작업 중' 표시를 최소 이만큼은 유지한다(읽기는 수 ms에 끝나 상태 알림(80ms 병합)에 잡히지 않기 때문) */
const MIN_SHOW_MS = 1500

const LOG_TEXT: Record<'file_created' | 'file_modified' | 'file_removed' | 'folder_created' | 'folder_removed', string> = {
  file_created: '파일 생성',
  file_modified: '파일 수정',
  file_removed: '파일 제거',
  folder_created: '폴더 생성',
  folder_removed: '폴더 제거'
}

interface PendingTool {
  project: string
  rel: string
  access: 'read' | 'write'
  existed: boolean
  agentId: string
  agentName: string
  /** 서브에이전트 안의 호출이면 그 서브에이전트 이름 */
  sub?: string
  startedAt: number
  /** 호출은 끝났지만 최소 표시 시간 때문에 표시만 남아 있는 상태 */
  ended?: boolean
  /** Bash 명령이 건드리는 폴더. 표시만 하고 생성·제거 기록은 감시기가 남긴다 */
  folder?: boolean
}

/**
 * 에이전트 도구가 준 경로를 트리(FileNode.rel)와 같은 키로 맞춘다. Windows에서는 경로 대소문자가 달라도 같은 파일이므로
 * 실제 파일 시스템의 표기(realpath.native)로 바꿔 키가 어긋나지 않게 한다. 실패하면 입력 표기를 그대로 쓴다.
 */
function trackedRel(project: string, p: string): string | undefined {
  const plain = toProjectRel(project, p)
  if (plain === undefined) return undefined
  try {
    const realRoot = fs.realpathSync.native(project)
    const realFile = fs.realpathSync.native(path.resolve(project, p))
    return toProjectRel(realRoot, realFile) ?? plain
  } catch {
    return plain
  }
}

function pendingActor(p: PendingTool): Actor {
  return p.sub === undefined ? { agentName: p.agentName } : { agentName: p.agentName, sub: p.sub }
}

export interface FileServiceHooks {
  /** 상태(활동 로그, 파일 표시)가 바뀌었음 */
  onSnapshotChange(): void
  /** 디렉토리 구조가 바뀌었을 수 있음 */
  onFilesChange(): void
  /** 해당 프로젝트에서 실행 중인 에이전트 이름들(감시기 변경의 주체 추정용) */
  runningAgentNames(project: string): string[]
  /** 해당 프로젝트에서 실행 중인 서브에이전트들(감시기 변경의 주체 추정용). 없으면 서브 단위 추정은 도구 호출 기록만 쓴다 */
  runningSubagents?(project: string): Actor[]
  /** 에이전트(agentId)의 서브에이전트(subId) 표시 이름. 모르면 undefined */
  subagentName?(agentId: string, subId: string): string | undefined
  /** 휴지통으로 보낸다. 없으면 휴지통 삭제는 지원하지 않는다 */
  trashItem?(abs: string): Promise<void>
}

/** 파일 트리/읽기/쓰기, 변경 감시, 에이전트 도구 호출 기반의 작업 중·수정 이력 추적 */
export class FileService {
  private watcher: fs.FSWatcher | undefined
  private watchedRoot: string | undefined
  private known = new Set<string>()
  /** 알고 있는 폴더(빈 폴더 포함). known은 파일만 담는다 */
  private knownDirs = new Set<string>()
  private suppressUntil = new Map<string, number>()
  private debounce = new Map<string, NodeJS.Timeout>()
  private pending = new Map<string, PendingTool>()
  /** 모든 도구 호출(파일 대상 아님 포함)의 호출자와 프로젝트: 호출 id → 호출자 */
  private callers = new Map<string, { project: string; actor: Actor }>()
  /** 프로젝트별로 에이전트·서브에이전트가 마지막으로 도구를 호출하거나 끝낸 시각(actorKey → 주체, ms) */
  private lastTool = new Map<string, Map<string, { actor: Actor; at: number }>>()

  constructor(
    private store: Store,
    private hooks: FileServiceHooks
  ) {}

  // ---------- 트리/읽기/쓰기 ----------

  /**
   * 프로젝트의 파일 트리. 항목 수에 한도(MAX_TREE_ENTRIES)가 있어 깊이 우선으로 훑으면 앞 폴더가 한도를 다 써서 뒤 폴더가 통째로 빠진다.
   * 그래서 얕은 층부터 훑고, 한 층에서는 항목이 적은 폴더부터 남은 한도를 균등하게 나눠 준다(작은 폴더는 항상 다 보인다).
   * 심볼릭 링크는 가리키는 대상의 종류로 보여 주고(프로젝트 밖·순환은 내용을 펼치지 않는다), 숨기는 항목은 없다.
   * 다만 node_modules·.git은 항목 하나로만 세고 내용은 읽지 않는다(lazy). 수만 개라 한도를 잠식하고 스캔이 느려지므로 펼칠 때 children()으로 읽는다.
   */
  async tree(project: string): Promise<FileNode[]> {
    const realRoot = await fs.promises.realpath(project).catch(() => project)
    const seen = new Set<string>([realRoot])
    const top: FileNode[] = []
    let left = MAX_TREE_ENTRIES
    let level: { rel: string; nodes: FileNode[] }[] = [{ rel: '', nodes: top }]
    while (level.length > 0 && left > 0) {
      const read = await Promise.all(
        level.map(async (dir) => {
          const entries = await fs.promises.readdir(path.join(project, dir.rel), { withFileTypes: true }).catch(() => [] as fs.Dirent[])
          return { dir, entries }
        })
      )
      const order = [...read].sort((x, y) => x.entries.length - y.entries.length)
      const next: typeof level = []
      for (let i = 0; i < order.length; i++) {
        const { dir, entries } = order[i]
        const quota = Math.min(entries.length, Math.floor(left / (order.length - i)))
        left -= quota
        entries.sort((x, y) => Number(y.isDirectory()) - Number(x.isDirectory()) || x.name.localeCompare(y.name))
        for (const entry of entries.slice(0, quota)) {
          const rel = dir.rel ? `${dir.rel}/${entry.name}` : entry.name
          let isDir = entry.isDirectory()
          let isFile = entry.isFile()
          let expand = isDir
          if ((isDir || entry.isSymbolicLink()) && isHeavyDirName(entry.name)) {
            dir.nodes.push({ name: entry.name, rel, isDir: true, lazy: true })
            continue
          }
          if (entry.isSymbolicLink()) {
            const st = await fs.promises.stat(path.join(project, rel)).catch(() => undefined)
            if (!st) continue // 끊어진 링크
            isDir = st.isDirectory()
            isFile = st.isFile()
            const real = isDir ? await fs.promises.realpath(path.join(project, rel)).catch(() => undefined) : undefined
            expand = !!real && isInside(realRoot, real) && !seen.has(real)
            if (real && expand) seen.add(real)
          }
          if (!isDir && !isFile) continue
          if (isDir) {
            const node: FileNode = { name: entry.name, rel, isDir: true, children: [] }
            dir.nodes.push(node)
            if (expand) next.push({ rel, nodes: node.children! })
          } else {
            dir.nodes.push({ name: entry.name, rel, isDir: false })
          }
        }
      }
      for (const { dir } of read) dir.nodes.sort((x, y) => Number(y.isDir) - Number(x.isDir) || x.name.localeCompare(y.name))
      level = next
    }
    return top
  }

  /**
   * 지연 폴더(lazy)의 한 층을 읽는다. 하위 폴더는 다시 lazy라 한 번에 한 층씩만 읽는다.
   * 심볼릭 링크는 tree()와 같이 대상 종류로 보이고, 프로젝트 밖 폴더이거나 읽을 수 없으면 빈 목록이다. 항목은 MAX_TREE_ENTRIES개까지.
   */
  async children(project: string, rel: string): Promise<FileNode[]> {
    try {
      const abs = resolveInside(project, rel)
      await this.assertRealInside(project, abs)
      const entries = await fs.promises.readdir(abs, { withFileTypes: true })
      const nodes = await Promise.all(
        entries.map(async (entry): Promise<FileNode | undefined> => {
          const childRel = rel ? `${rel}/${entry.name}` : entry.name
          let isDir = entry.isDirectory()
          let isFile = entry.isFile()
          if (entry.isSymbolicLink()) {
            const st = await fs.promises.stat(path.join(abs, entry.name)).catch(() => undefined)
            if (!st) return undefined
            isDir = st.isDirectory()
            isFile = st.isFile()
          }
          if (isDir) return { name: entry.name, rel: childRel, isDir: true, lazy: true }
          return isFile ? { name: entry.name, rel: childRel, isDir: false } : undefined
        })
      )
      return nodes
        .filter((n): n is FileNode => !!n)
        .sort((x, y) => Number(y.isDir) - Number(x.isDir) || x.name.localeCompare(y.name))
        .slice(0, MAX_TREE_ENTRIES)
    } catch {
      return []
    }
  }

  /** 심볼릭 링크 등으로 프로젝트 밖을 가리키지 않는지: 존재하는 가장 가까운 상위 경로의 실제 경로로 검사 */
  private async assertRealInside(root: string, abs: string): Promise<void> {
    const realRoot = await fs.promises.realpath(root)
    let probe = abs
    for (;;) {
      try {
        const real = await fs.promises.realpath(probe)
        if (!isInside(realRoot, real)) throw new Error('프로젝트 폴더 밖의 경로는 사용할 수 없습니다.')
        return
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
        const parent = path.dirname(probe)
        if (parent === probe) throw e
        probe = parent
      }
    }
  }

  async read(project: string, rel: string): Promise<FileReadResult> {
    try {
      const abs = resolveInside(project, rel)
      await this.assertRealInside(project, abs)
      const stat = await fs.promises.stat(abs)
      if (!stat.isFile()) return { ok: false, reason: 'error', message: '파일이 아닙니다.' }
      if (stat.size > MAX_READ_BYTES) {
        return { ok: false, reason: 'too_large', message: `파일이 너무 큽니다(${Math.ceil(stat.size / 1024)}KB, 최대 ${MAX_READ_BYTES / 1024}KB).` }
      }
      const buf = await fs.promises.readFile(abs)
      if (buf.subarray(0, 8000).includes(0)) return { ok: false, reason: 'binary', message: '바이너리 파일은 열 수 없습니다.' }
      return { ok: true, content: buf.toString('utf-8') }
    } catch (e) {
      return { ok: false, reason: 'error', message: (e as Error).message }
    }
  }

  /** 미디어로 보여 줄 파일의 실제 경로. 프로젝트 밖(심볼릭 링크 포함)이거나 파일이 아니면 던진다 */
  async mediaPath(project: string, rel: string): Promise<string> {
    const abs = resolveInside(project, rel)
    await this.assertRealInside(project, abs)
    if (!(await fs.promises.stat(abs)).isFile()) throw new Error('파일이 아닙니다.')
    return abs
  }

  /** 마크다운 미리보기의 상대 경로 이미지. 프로젝트 안의 이미지 파일만 data URL로 돌려준다. */
  async readImage(project: string, mdRel: string, src: string): Promise<string | undefined> {
    try {
      const rel = resolveImageRel(mdRel, src)
      const mime = rel === undefined ? undefined : IMAGE_MIME[path.extname(rel).toLowerCase()]
      if (rel === undefined || !mime) return undefined
      const abs = resolveInside(project, rel)
      await this.assertRealInside(project, abs)
      const stat = await fs.promises.stat(abs)
      if (!stat.isFile() || stat.size > MAX_IMAGE_BYTES) return undefined
      const data = await fs.promises.readFile(abs)
      return `data:${mime};base64,${data.toString('base64')}`
    } catch {
      return undefined
    }
  }

  /**
   * 대화 답변의 마크다운 이미지 경로(절대 경로, 프로젝트 상대 경로, file://)를 data URL로. 심볼릭 링크를 풀어도 프로젝트 안인 이미지 파일(SVG 포함)만 읽는다.
   * 프로젝트 밖·없는 파일·큰 파일은 undefined. SVG는 <img>로만 쓰도록 data URL로 돌려준다.
   */
  async readChatImage(project: string, src: string): Promise<string | undefined> {
    if (typeof src !== 'string' || src === '' || src.length > MAX_LINK_LENGTH) return undefined
    const candidates = (): string[] => {
      if (/^file:/i.test(src)) {
        try {
          const host = new URL(src).hostname
          if (host !== '' && host !== 'localhost') return []
          return [fileURLToPath(src)]
        } catch {
          return []
        }
      }
      if (/^[a-z][a-z0-9+.-]{2,}:/i.test(src) || src.startsWith('//') || src.startsWith('\\')) return []
      const noQuery = src.split(/[?#]/)[0]
      let decoded = src
      try {
        decoded = decodeURIComponent(src)
      } catch {
        /* 디코딩할 수 없으면 그대로 */
      }
      return [...new Set([src, decoded, noQuery])]
    }
    for (const c of candidates()) {
      try {
        if (/^[\\/]{2}/.test(c)) continue
        const abs = path.isAbsolute(c) ? path.resolve(c) : path.resolve(project, c)
        if (/^[\\/]{2}/.test(abs)) continue
        const mime = IMAGE_MIME[path.extname(abs).toLowerCase()]
        if (!mime) continue
        await this.assertRealInside(project, abs)
        const stat = await fs.promises.stat(abs)
        if (!stat.isFile() || stat.size > MAX_IMAGE_BYTES) continue
        return `data:${mime};base64,${(await fs.promises.readFile(abs)).toString('base64')}`
      } catch {
        /* 다음 후보 */
      }
    }
    return undefined
  }

  /** 절대 경로 이미지 파일 한 개를 data URL로(프로젝트 밖도 가능). 호출하는 쪽이 이 경로를 읽어도 되는지 먼저 확인해야 한다 */
  async readImageFile(abs: string, maxBytes = MAX_GENERATED_IMAGE_BYTES): Promise<string | undefined> {
    try {
      const mime = IMAGE_MIME[path.extname(abs).toLowerCase()]
      if (!path.isAbsolute(abs) || !mime || mime === 'image/svg+xml') return undefined
      const stat = await fs.promises.stat(abs)
      if (!stat.isFile() || stat.size > maxBytes) return undefined
      return `data:${mime};base64,${(await fs.promises.readFile(abs)).toString('base64')}`
    } catch {
      return undefined
    }
  }

  /**
   * 마크다운 본문의 경로들 중 프로젝트 안에 실제로 있는 파일을 프로젝트 상대 경로('/' 구분)로. 아니면 undefined.
   * 앞의 MAX_LINK_TARGETS개만 확인하고, MAX_LINK_LENGTH자를 넘는 경로는 확인하지 않는다.
   */
  async resolveFileLinks(project: string, mdRel: string, targets: string[]): Promise<(string | undefined)[]> {
    const realRoot = await fs.promises.realpath(project)
    const resolveOne = async (target: string): Promise<string | undefined> => {
      if (typeof target !== 'string' || target.length > MAX_LINK_LENGTH) return undefined
      for (const rel of fileLinkCandidates(mdRel, target)) {
        try {
          const abs = resolveInside(project, rel)
          await this.assertRealInside(project, abs)
          if (!(await fs.promises.stat(abs)).isFile()) continue
          // 대소문자만 다른 표기도 파일 트리와 같은 키(실제 표기)로 맞춘다.
          return toProjectRel(realRoot, await fs.promises.realpath(abs)) ?? rel
        } catch {
          /* 다음 후보 */
        }
      }
      return undefined
    }
    return Promise.all(targets.slice(0, MAX_LINK_TARGETS).map(resolveOne))
  }

  /** 앱 편집기에서 저장. 활동 로그에는 에이전트 대신 '사용자'로 기록한다. */
  async write(project: string, rel: string, content: string): Promise<void> {
    const abs = resolveInside(project, rel)
    await this.assertRealInside(project, abs)
    const existed = fs.existsSync(abs)
    this.suppress(rel)
    await fs.promises.mkdir(path.dirname(abs), { recursive: true })
    await fs.promises.writeFile(abs, content, 'utf-8')
    this.suppress(rel)
    this.recordChange(project, rel, existed ? 'file_modified' : 'file_created', { agentName: '사용자' })
    this.hooks.onFilesChange()
  }

  // ---------- 파일 디렉토리 편집(사용자 동작) ----------

  private static readonly USER: Actor = { agentName: '사용자' }

  /** 경로(rel)가 가리키는 항목 아래의 파일들과 폴더들(자신 포함)을 {rel}로. 파일이면 자신 하나 */
  private entriesUnder(abs: string, rel: string, top = true): { files: string[]; dirs: string[] } {
    const none = { files: [], dirs: [] }
    const stat = fs.lstatSync(abs, { throwIfNoEntry: false })
    if (!stat) return none
    if (!stat.isDirectory()) return isHeavyRel(rel) ? none : { files: [rel], dirs: [] }
    if (isHeavyRel(rel) && !top) return none // node_modules·.git 안은 항목마다 이력을 남기지 않는다(수만 개, 감시도 무시)
    const out = { files: [] as string[], dirs: [rel] }
    if (isHeavyRel(rel)) return out
    for (const n of fs.readdirSync(abs)) {
      const sub = this.entriesUnder(path.join(abs, n), `${rel}/${n}`, false)
      out.files.push(...sub.files)
      out.dirs.push(...sub.dirs)
    }
    return out
  }

  /** 감시 중인 프로젝트이면 파일·폴더를 아는 목록에 넣는다(이미 기록한 변경을 감시기가 다시 새 것으로 보지 않게) */
  private track(project: string, files: string[], dirs: string[]): void {
    if (this.watchedRoot !== project) return
    for (const f of files) this.known.add(f)
    for (const d of dirs) this.knownDirs.add(d)
  }

  private exists(abs: string): boolean {
    return fs.lstatSync(abs, { throwIfNoEntry: false }) !== undefined
  }

  private async entryAbs(project: string, rel: string, notRoot = false): Promise<string> {
    if (notRoot && !rel) throw new Error('프로젝트 폴더 자체는 바꿀 수 없습니다.')
    const abs = resolveInside(project, rel)
    await this.assertRealInside(project, abs)
    return abs
  }

  async createEntry(project: string, parentRel: string, name: string, isDir: boolean): Promise<string> {
    const invalid = validateEntryName(name)
    if (invalid) throw new Error(invalid)
    const rel = parentRel ? `${parentRel}/${name}` : name
    const abs = await this.entryAbs(project, rel)
    if (this.exists(abs)) throw new Error(`'${name}' 이름이 이미 있습니다.`)
    this.suppress(rel)
    if (isDir) {
      await fs.promises.mkdir(abs)
      this.recordChange(project, rel, 'folder_created', FileService.USER)
    } else {
      await fs.promises.writeFile(abs, '', { flag: 'wx' })
      this.recordChange(project, rel, 'file_created', FileService.USER)
    }
    this.hooks.onFilesChange()
    return rel
  }

  async renameEntry(project: string, rel: string, name: string): Promise<string> {
    const invalid = validateEntryName(name)
    if (invalid) throw new Error(invalid)
    const abs = await this.entryAbs(project, rel, true)
    const dir = path.posix.dirname(rel)
    const destRel = dir === '.' ? name : `${dir}/${name}`
    const destAbs = await this.entryAbs(project, destRel)
    // Windows는 대소문자만 바꾸는 이름 변경이 같은 파일을 가리키므로 허용한다
    if (this.exists(destAbs) && destAbs.toLowerCase() !== abs.toLowerCase()) throw new Error(`'${name}' 이름이 이미 있습니다.`)
    await this.relocate(project, rel, destRel, abs, destAbs, (from, to) => fs.promises.rename(from, to))
    return destRel
  }

  /** srcRel을 destDirRel 폴더 안으로 옮기거나(move) 복사한다. 같은 이름이 있으면 덮어쓰지 않고 ' 복사' 접미를 붙인다 */
  async pasteEntry(project: string, srcRel: string, destDirRel: string, move: boolean): Promise<string> {
    const srcAbs = await this.entryAbs(project, srcRel, true)
    const dirAbs = await this.entryAbs(project, destDirRel)
    const srcStat = await fs.promises.lstat(srcAbs)
    if (!(await fs.promises.stat(dirAbs)).isDirectory()) throw new Error('붙여넣을 위치가 폴더가 아닙니다.')
    if (srcStat.isDirectory() && (destDirRel === srcRel || destDirRel.startsWith(srcRel + '/'))) throw new Error('폴더를 자기 자신 안으로 옮기거나 복사할 수 없습니다.')
    const name = path.posix.basename(srcRel)
    const sameDir = (path.posix.dirname(srcRel) === '.' ? '' : path.posix.dirname(srcRel)) === destDirRel
    if (move && sameDir) return srcRel
    const finalName = this.exists(path.join(dirAbs, name)) ? copyName(name, srcStat.isDirectory(), (c) => this.exists(path.join(dirAbs, c))) : name
    const destRel = destDirRel ? `${destDirRel}/${finalName}` : finalName
    const destAbs = path.join(dirAbs, finalName)
    if (move) await this.relocate(project, srcRel, destRel, srcAbs, destAbs, (from, to) => fs.promises.rename(from, to))
    else await this.relocate(project, srcRel, destRel, srcAbs, destAbs, (from, to) => fs.promises.cp(from, to, { recursive: true, errorOnExist: true, force: false }), true)
    return destRel
  }

  /** from을 to로 옮기거나(keepSource가 아니면) 복사하고, 영향 받은 파일을 활동 로그·감시 억제에 반영한다 */
  private async relocate(project: string, srcRel: string, destRel: string, srcAbs: string, destAbs: string, op: (from: string, to: string) => Promise<void>, keepSource = false): Promise<void> {
    const before = this.entriesUnder(srcAbs, srcRel)
    const isDir = before.dirs.includes(srcRel)
    this.suppress(srcRel)
    this.suppress(destRel)
    for (const f of [...before.files, ...before.dirs]) {
      this.suppress(f)
      this.suppress(destRel + f.slice(srcRel.length))
    }
    await op(srcAbs, destAbs)
    if (isDir) {
      // 폴더는 폴더 하나로만 기록한다(안의 파일마다 기록하면 로그가 같은 일로 가득 찬다)
      if (!keepSource) this.recordChange(project, srcRel, 'folder_removed', FileService.USER)
      this.recordChange(project, destRel, 'folder_created', FileService.USER)
      this.track(project, before.files.map((f) => destRel + f.slice(srcRel.length)), before.dirs.map((d) => destRel + d.slice(srcRel.length)))
    } else {
      if (!keepSource) for (const f of before.files) this.recordChange(project, f, 'file_removed', FileService.USER)
      for (const f of before.files) this.recordChange(project, destRel + f.slice(srcRel.length), 'file_created', FileService.USER)
    }
    this.hooks.onFilesChange()
  }

  async deleteEntry(project: string, rel: string, permanent: boolean): Promise<void> {
    const abs = await this.entryAbs(project, rel, true)
    if (!this.exists(abs)) throw new Error('이미 없는 항목입니다.')
    const before = this.entriesUnder(abs, rel)
    const isDir = before.dirs.includes(rel)
    this.suppress(rel)
    for (const f of [...before.files, ...before.dirs]) this.suppress(f)
    if (permanent) await removeSafe(abs)
    else {
      if (!this.hooks.trashItem) throw new Error('휴지통을 사용할 수 없습니다.')
      await this.hooks.trashItem(abs)
    }
    if (isDir) this.recordChange(project, rel, 'folder_removed', FileService.USER)
    else for (const f of before.files) this.recordChange(project, f, 'file_removed', FileService.USER)
    this.hooks.onFilesChange()
  }

  // ---------- 표시용 마크 ----------

  /** 파일별 표시 정보: 작업 중인 에이전트(진행 중인 도구 호출 기준)와 마지막 수정자/시각 */
  marks(project: string): Record<string, FileMark> {
    const result: Record<string, FileMark> = {}
    const records = this.store.data.marks[project]
    if (records) normalizeMarks(records)
    for (const [rel, m] of Object.entries(records ?? {})) {
      result[rel] = { workers: [], lastBy: m.lastBy, lastSub: m.lastSub, lastAt: m.lastAt, lasts: [...(m.lastWorks ?? [])] }
    }
    for (const p of this.pending.values()) {
      if (p.project !== project) continue
      const mark = (result[p.rel] ??= { workers: [], lasts: [] })
      const actor = pendingActor(p)
      if (!mark.workers.some((w) => actorKey(w) === actorKey(actor))) mark.workers.push(actor)
    }
    for (const mark of Object.values(result)) mark.lasts = mark.lasts.filter((l) => !mark.workers.some((w) => actorKey(w) === actorKey(l)))
    return result
  }

  // ---------- 에이전트 도구 호출 연동 ----------

  private touch(project: string, actor: Actor): void {
    const m = this.lastTool.get(project) ?? new Map<string, { actor: Actor; at: number }>()
    m.set(actorKey(actor), { actor, at: Date.now() })
    this.lastTool.set(project, m)
  }

  /** 최근 RECENT_MS 안에 도구를 호출했거나 끝낸 에이전트·서브에이전트들 */
  private recentActors(project: string): Actor[] {
    const now = Date.now()
    return [...(this.lastTool.get(project)?.values() ?? [])].filter((e) => now - e.at <= RECENT_MS).sort((x, y) => x.at - y.at).map((e) => e.actor)
  }

  /** subId: 서브에이전트 안의 호출이면 그 서브에이전트 id(훅 입력의 agent_id) */
  onToolStart(project: string, agent: { id: string; name: string }, toolName: string, toolInput: unknown, toolUseId: string, subId?: string): void {
    const sub = subId ? (this.hooks.subagentName?.(agent.id, subId) ?? '서브에이전트') : undefined
    const actor: Actor = sub === undefined ? { agentName: agent.name } : { agentName: agent.name, sub }
    if (!isSubagentLaunch(toolName)) {
      // 서브에이전트를 띄운 호출은 부모가 직접 작업한 것이 아니다. 최근 호출로 잡으면 서브가 한 변경이 '알 수 없음'이 된다
      this.callers.set(toolUseId, { project, actor })
      this.touch(project, actor)
    }
    if (toolName === 'Bash') this.startFolderTargets(project, agent, actor, sub, toolUseId, toolInput)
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
      startedAt: Date.now()
    })
    if (target.access === 'write') this.suppress(rel)
    setLastWork((this.store.data.marks[project] ??= {}), rel, actor, Date.now())
    this.hooks.onSnapshotChange()
  }

  /** Bash의 mkdir/rmdir/rm/mv/cp가 건드리는 폴더를 '작업 중'으로 표시한다(생성·제거 기록은 감시기가 남긴다) */
  private startFolderTargets(project: string, agent: { id: string; name: string }, actor: Actor, sub: string | undefined, toolUseId: string, toolInput: unknown): void {
    const command = typeof toolInput === 'object' && toolInput !== null ? (toolInput as Record<string, unknown>).command : undefined
    let n = 0
    for (const t of extractBashFolderTargets(command)) {
      const abs = path.resolve(project, t.path)
      const isDir = fs.statSync(abs, { throwIfNoEntry: false })?.isDirectory() === true
      if (!isDir && !t.mayNotExist) continue
      const rel = trackedRel(project, abs)
      if (!rel) continue
      this.pending.set(`${toolUseId}#dir${n++}`, { project, rel, access: 'write', existed: isDir, agentId: agent.id, agentName: agent.name, sub, startedAt: Date.now(), folder: true })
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
    this.suppress(p.rel)
    if (ok) this.recordChange(p.project, p.rel, p.existed ? 'file_modified' : 'file_created', pendingActor(p))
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
  clearAgent(agentId: string): void {
    let changed = false
    for (const [id, p] of this.pending) {
      if (p.agentId === agentId && !p.ended) {
        this.pending.delete(id)
        changed = true
      }
    }
    if (changed) this.hooks.onSnapshotChange()
  }

  private recordChange(project: string, rel: string, kind: ActivityKind, actor: Actor): void {
    if (kind === 'file_created') this.track(project, [rel], [])
    if (kind === 'folder_created') this.track(project, [], [rel])
    if (kind === 'file_removed' || kind === 'folder_removed') {
      delete this.store.data.marks[project]?.[rel]
      if (kind === 'folder_removed') this.dropMarksUnder(project, rel)
    } else {
      const rec = { ...this.store.data.marks[project]?.[rel], lastBy: actor.agentName, lastAt: Date.now() }
      if (actor.sub === undefined) delete rec.lastSub
      else rec.lastSub = actor.sub
      ;(this.store.data.marks[project] ??= {})[rel] = rec
      // Bash 등 훅이 대상 파일을 모르는 도구의 변경도 그 에이전트의 마지막 작업 위치로 남긴다
      if (isAgentActor(actor.agentName)) setLastWork(this.store.data.marks[project], rel, actor, Date.now())
    }
    const label = LOG_TEXT[kind as keyof typeof LOG_TEXT]
    this.store.addLog(project, { kind, text: `${label}: ${rel}`, agentName: actor.agentName, ...(actor.sub === undefined ? {} : { sub: actor.sub }) })
    this.hooks.onSnapshotChange()
  }

  /** 폴더가 사라지면 안쪽 파일·폴더의 표시도 함께 지운다(기록은 폴더 하나만 남긴다) */
  private dropMarksUnder(project: string, rel: string): void {
    const marks = this.store.data.marks[project]
    if (marks) for (const k of Object.keys(marks)) if (k.startsWith(rel + '/')) delete marks[k]
  }

  // ---------- 변경 감시(생성/수정/제거) ----------

  private suppress(rel: string): void {
    this.suppressUntil.set(rel, Date.now() + SUPPRESS_MS)
  }

  stopWatch(): void {
    this.watcher?.close()
    this.watcher = undefined
    this.watchedRoot = undefined
    this.known.clear()
    this.knownDirs.clear()
    for (const t of this.debounce.values()) clearTimeout(t)
    this.debounce.clear()
  }

  async startWatch(project: string): Promise<void> {
    if (this.watchedRoot === project) return
    this.stopWatch()
    this.watchedRoot = project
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
    collect(await this.tree(project))
    if (this.watchedRoot !== project) return // 스캔 중 프로젝트가 바뀜
    this.known = known
    this.knownDirs = knownDirs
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
      this.watcher.on('error', () => this.stopWatch())
    } catch {
      this.watcher = undefined // 감시를 지원하지 않으면 도구 호출 기반 기록만 동작
    }
  }

  private async evaluate(project: string, rel: string): Promise<void> {
    if (this.watchedRoot !== project) return
    let stat: fs.Stats | undefined
    try {
      stat = await fs.promises.stat(path.join(project, rel))
    } catch {
      stat = undefined
    }
    const suppressed = (r: string): boolean => (this.suppressUntil.get(r) ?? 0) > Date.now()
    const actor = (): Actor => attributeActor(this.hooks.runningAgentNames(project), this.recentActors(project), this.hooks.runningSubagents?.(project))

    if (stat) {
      // 새로 생긴 폴더(빈 폴더 포함)와 그 안에서 처음 보이는 상위 폴더들. 가장 위의 새 폴더 하나만 기록한다
      const dirs = stat.isDirectory() ? [...rel.split('/').slice(0, -1).map((_, i, a) => a.slice(0, i + 1).join('/')), rel] : rel.split('/').slice(0, -1).map((_, i, a) => a.slice(0, i + 1).join('/'))
      const fresh = dirs.filter((d) => d !== '' && !this.knownDirs.has(d))
      if (fresh.length > 0) {
        for (const d of fresh) this.knownDirs.add(d)
        // 새 폴더 안에 이미 있는 하위 폴더도 함께 등록한다(한 번에 만든 중첩 폴더는 가장 위 하나로 기록)
        for (const d of this.entriesUnder(path.join(project, fresh[0]), fresh[0]).dirs) this.knownDirs.add(d)
        // 이미 알던 파일이 고쳐진 것뿐이면(트리 한도로 폴더를 못 읽어 둔 경우) 새 폴더로 보지 않는다
        if (!suppressed(fresh[0]) && (stat.isDirectory() || !this.known.has(rel))) {
          this.recordChange(project, fresh[0], 'folder_created', actor())
          this.hooks.onFilesChange()
        }
      }
    }
    if (stat?.isFile()) {
      const isNew = !this.known.has(rel)
      this.known.add(rel)
      if (suppressed(rel)) return
      this.recordChange(project, rel, isNew ? 'file_created' : 'file_modified', actor())
      this.hooks.onFilesChange()
    } else if (!stat) {
      // 안쪽 항목의 사라짐이 먼저 와도 가장 위에서 사라진 폴더 하나로 모아 기록한다(폴더 제거를 파일마다 남기지 않는다)
      const parts = rel.split('/')
      let top = rel
      for (let i = 1; i < parts.length; i++) {
        const up = parts.slice(0, i).join('/')
        if (this.knownDirs.has(up) && !fs.existsSync(path.join(project, up))) {
          top = up
          break
        }
      }
      const inTop = (k: string): boolean => k === top || k.startsWith(top + '/')
      const files = [...this.known].filter(inTop)
      const dirs = [...this.knownDirs].filter(inTop)
      for (const k of files) this.known.delete(k)
      for (const k of dirs) this.knownDirs.delete(k)
      if (files.length === 0 && dirs.length === 0) return
      // 폴더가 사라지면 비어 있었어도 트리를 다시 읽어야 한다(예전에는 파일이 있을 때만 알렸다)
      if (suppressed(top) || suppressed(rel)) return
      if (dirs.includes(top)) {
        this.recordChange(project, top, 'folder_removed', actor())
      } else {
        for (const k of files) this.recordChange(project, k, 'file_removed', actor())
      }
      this.hooks.onFilesChange()
    }
  }
}
