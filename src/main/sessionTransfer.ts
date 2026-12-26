import fs from 'node:fs'
import path from 'node:path'
import { matchesProjectDirName } from '../core/paths'

/** 원본이 대상보다 새로운지(대상이 없으면 true). 복사할 때 수정 시각을 보존하므로 바뀌지 않은 파일은 같다고 본다 */
function isNewer(src: string, dest: string): boolean {
  if (!fs.existsSync(dest)) return true
  return fs.statSync(src).mtimeMs - fs.statSync(dest).mtimeMs > 1
}

/** 파일·폴더를 대상에 합친다: 대상에만 있는 것은 두고, 없거나 원본이 더 새로운 파일만 복사한다 */
function mergeCopy(from: string, to: string): void {
  fs.cpSync(from, to, { recursive: true, preserveTimestamps: true, filter: (src, dest) => fs.statSync(src).isDirectory() || isNewer(src, dest) })
}

/**
 * 서브에이전트 기록 복사. 실패해도 이미 복사한 본 대화는 열 수 있어야 하므로 던지지 않고 false를 돌려준다
 * (호출부가 문맥이 이어지지 않을 수 있다고 안내한다).
 */
function copySubRecords(copy: () => void): boolean {
  try {
    copy()
    return true
  } catch (e) {
    console.error('서브에이전트 기록을 복사하지 못했습니다:', e)
    return false
  }
}

/**
 * 계정 전환 시 대화 문맥을 잇기 위해, 세션 transcript(<configDir>/projects/<인코딩된 cwd>/<sessionId>.jsonl)를
 * 새 계정의 configDir 같은 위치로 복사한다. 이후 새 계정으로 resume 하면 같은 대화가 이어진다.
 * 서브에이전트 기록(<sessionId>/subagents, 중첩 포함)은 같은 이름의 폴더에 있어 폴더째 합친다. 폴더의 tool-results는
 * 기록이 옛 계정 폴더의 절대 경로로 참조하므로 옛 폴더가 있는 동안은 복사 없이도 읽히지만, 따로 가리지 않고 함께 복사한다.
 * 원본이 없거나 서브 기록을 복사하지 못하면 false.
 */
export function transferSession(projectPath: string, sessionId: string, fromConfigDir: string, toConfigDir: string): boolean {
  const fromProjects = path.join(fromConfigDir, 'projects')
  let dirs: string[]
  try {
    dirs = fs.readdirSync(fromProjects)
  } catch {
    return false
  }
  for (const dirName of dirs) {
    if (!matchesProjectDirName(dirName, projectPath)) continue
    const src = path.join(fromProjects, dirName, `${sessionId}.jsonl`)
    if (!fs.existsSync(src)) continue
    const destDir = path.join(toConfigDir, 'projects', dirName)
    fs.mkdirSync(destDir, { recursive: true })
    fs.copyFileSync(src, path.join(destDir, `${sessionId}.jsonl`))
    const subs = path.join(fromProjects, dirName, sessionId)
    return !fs.existsSync(subs) || copySubRecords(() => mergeCopy(subs, path.join(destDir, sessionId)))
  }
  return false
}

/** 해당 계정 폴더에 세션 transcript가 있는지 */
export function hasSession(projectPath: string, sessionId: string, configDir: string): boolean {
  const projects = path.join(configDir, 'projects')
  try {
    return fs.readdirSync(projects).some((d) => matchesProjectDirName(d, projectPath) && fs.existsSync(path.join(projects, d, `${sessionId}.jsonl`)))
  } catch {
    return false
  }
}

/** Codex 세션 기록(rollout)을 찾는다: <home>/sessions/YYYY/MM/DD/rollout-<시각>-<threadId>.jsonl. 상대 경로를 돌려준다 */
function findCodexRollout(home: string, threadId: string): string | undefined {
  const root = path.join(home, 'sessions')
  const suffix = `-${threadId}.jsonl`
  const walk = (dir: string): string | undefined => {
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return undefined
    }
    for (const e of entries) {
      const p = path.join(dir, e.name)
      if (e.isDirectory()) {
        const found = walk(p)
        if (found) return found
      } else if (e.name.endsWith(suffix)) return path.relative(root, p)
    }
    return undefined
  }
  return walk(root)
}

/** rollout 첫 줄(session_meta)에 적힌 thread id와 서브에이전트의 부모 thread id. 첫 줄은 수십 KB일 수 있어 줄 끝까지만 읽는다 */
function codexMeta(file: string): { id?: string; parent?: string } {
  const fd = fs.openSync(file, 'r')
  const chunks: Buffer[] = []
  try {
    for (let pos = 0; ; ) {
      const buf = Buffer.alloc(64 * 1024)
      const n = fs.readSync(fd, buf, 0, buf.length, pos)
      const end = buf.subarray(0, n).indexOf(10)
      chunks.push(buf.subarray(0, end < 0 ? n : end))
      if (end >= 0 || n === 0) break
      pos += n
    }
  } finally {
    fs.closeSync(fd)
  }
  try {
    const p = JSON.parse(Buffer.concat(chunks).toString('utf8')).payload
    return { id: p?.id, parent: p?.parent_thread_id ?? p?.source?.subagent?.thread_spawn?.parent_thread_id }
  } catch {
    return {} // 쓰다 만 파일 등
  }
}

/** thread가 띄운 서브에이전트(중첩 포함)의 rollout 경로들(sessions 기준 상대 경로) */
function codexSubRollouts(home: string, threadId: string): string[] {
  const root = path.join(home, 'sessions')
  const children = new Map<string, { id: string; rel: string }[]>()
  for (const rel of fs.readdirSync(root, { recursive: true, encoding: 'utf8' })) {
    if (!rel.endsWith('.jsonl')) continue
    const { id, parent } = codexMeta(path.join(root, rel))
    if (id && parent) children.set(parent, [...(children.get(parent) ?? []), { id, rel }])
  }
  const found: string[] = []
  const queue = [threadId]
  for (let i = 0; i < queue.length; i++) {
    for (const c of children.get(queue[i]!) ?? []) {
      if (queue.includes(c.id)) continue
      queue.push(c.id)
      found.push(c.rel)
    }
  }
  return found
}

/** 해당 Codex 계정 폴더에 thread 기록이 있는지 */
export function hasCodexSession(threadId: string, home: string): boolean {
  return findCodexRollout(home, threadId) !== undefined
}

/**
 * 계정 전환 시 Codex thread 기록(rollout)을 새 계정 폴더의 같은 위치로 복사한다(인증 정보는 건드리지 않는다).
 * 서브에이전트는 thread마다 rollout이 따로 있어 부모 → 자식으로 따라가 함께 복사한다. 원본이 없거나 서브 기록을 복사하지 못하면 false
 */
export function transferCodexSession(threadId: string, fromHome: string, toHome: string): boolean {
  const rel = findCodexRollout(fromHome, threadId)
  if (!rel) return false
  const dest = path.join(toHome, 'sessions', rel)
  fs.mkdirSync(path.dirname(dest), { recursive: true })
  fs.copyFileSync(path.join(fromHome, 'sessions', rel), dest)
  return copySubRecords(() => {
    for (const sub of codexSubRollouts(fromHome, threadId)) mergeCopy(path.join(fromHome, 'sessions', sub), path.join(toHome, 'sessions', sub))
  })
}

/** Antigravity 대화 기록이 있는 계정 폴더 안의 하위 폴더들(<계정 폴더>/.gemini/antigravity-cli/<하위 폴더>/<세션 id>[.확장자]) */
const AGY_STORES = ['conversations', 'brain', 'implicit']

const agyStoreDir = (home: string, store: string): string => path.join(home, '.gemini', 'antigravity-cli', store)

/** 세션 id로 시작하는(id 또는 id.확장자) 항목들의 이름 */
function agyEntries(home: string, store: string, sessionId: string): string[] {
  try {
    return fs.readdirSync(agyStoreDir(home, store)).filter((n) => n === sessionId || n.startsWith(`${sessionId}.`))
  } catch {
    return []
  }
}

/** 해당 Antigravity 계정 폴더에 세션(대화) 기록이 있는지 */
export function hasAgySession(sessionId: string, home: string): boolean {
  return AGY_STORES.some((s) => agyEntries(home, s, sessionId).length > 0)
}

/** 대화 하나의 서브에이전트(중첩 포함) id들: 부모의 brain/<id>/.system_generated/subagents/<자식 id>.json */
function agySubIds(home: string, sessionId: string): string[] {
  const queue = [sessionId]
  for (let i = 0; i < queue.length; i++) {
    const dir = path.join(agyStoreDir(home, 'brain'), queue[i]!, '.system_generated', 'subagents')
    if (!fs.existsSync(dir)) continue
    for (const file of fs.readdirSync(dir)) {
      const child = file.slice(0, -'.json'.length)
      if (file.endsWith('.json') && file !== 'read.json' && !queue.includes(child)) queue.push(child)
    }
  }
  return queue.slice(1)
}

/**
 * 대화 하나의 sqlite 파일 묶음(conversations/<id>.db와 -wal·-shm)을 옮긴다. 서로 다른 시점의 db와 wal이 섞이면 깨지므로
 * 파일별로 고르지 않고 묶음째 바꾸고, 원본에 없는 대상의 wal·shm은 지운다. onlyNewer면 원본 묶음이 더 새로울 때만 바꾼다.
 */
function copyAgyConversation(sessionId: string, fromHome: string, toHome: string, onlyNewer: boolean): boolean {
  const from = agyStoreDir(fromHome, 'conversations')
  const to = agyStoreDir(toHome, 'conversations')
  const names = agyEntries(fromHome, 'conversations', sessionId)
  if (names.length === 0) return false
  const old = agyEntries(toHome, 'conversations', sessionId)
  // shm은 읽기만 해도 바뀌는 색인이라 새로움 판단에서 뺀다
  const latest = (dir: string, list: string[]): number => Math.max(0, ...list.filter((n) => !n.endsWith('-shm')).map((n) => fs.statSync(path.join(dir, n)).mtimeMs))
  if (onlyNewer && latest(from, names) - latest(to, old) <= 1) return true
  for (const name of old) if (/-(wal|shm)$/.test(name) && !names.includes(name)) fs.rmSync(path.join(to, name))
  fs.mkdirSync(to, { recursive: true })
  for (const name of names) fs.cpSync(path.join(from, name), path.join(to, name), { recursive: true, preserveTimestamps: true })
  return true
}

/**
 * 계정 전환 시 Antigravity 세션 기록(conversations·brain·implicit의 해당 세션 항목)을 새 계정 폴더로 복사한다(인증 정보는 건드리지 않는다).
 * 서브에이전트는 conversationId가 따로라 부모 → 자식으로 따라가 함께 복사한다. 원본이 없거나 서브 기록을 복사하지 못하면 false
 */
export function transferAgySession(sessionId: string, fromHome: string, toHome: string): boolean {
  let copied = copyAgyConversation(sessionId, fromHome, toHome, false)
  for (const store of ['brain', 'implicit']) {
    for (const name of agyEntries(fromHome, store, sessionId)) {
      const dest = path.join(agyStoreDir(toHome, store), name)
      fs.mkdirSync(path.dirname(dest), { recursive: true })
      fs.cpSync(path.join(agyStoreDir(fromHome, store), name), dest, { recursive: true, preserveTimestamps: true })
      copied = true
    }
  }
  if (!copied) return false
  return copySubRecords(() => {
    for (const id of agySubIds(fromHome, sessionId)) {
      copyAgyConversation(id, fromHome, toHome, true)
      for (const store of ['brain', 'implicit']) {
        for (const name of agyEntries(fromHome, store, id)) mergeCopy(path.join(agyStoreDir(fromHome, store), name), path.join(agyStoreDir(toHome, store), name))
      }
    }
  })
}
