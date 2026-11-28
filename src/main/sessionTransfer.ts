import fs from 'node:fs'
import path from 'node:path'
import { matchesProjectDirName } from '../core/paths'

/**
 * 계정 전환 시 대화 문맥을 잇기 위해, 세션 transcript(<configDir>/projects/<인코딩된 cwd>/<sessionId>.jsonl)를
 * 새 계정의 configDir 같은 위치로 복사한다. 이후 새 계정으로 resume 하면 같은 대화가 이어진다.
 * 원본이 없으면 false.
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
    return true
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

/** 해당 Codex 계정 폴더에 thread 기록이 있는지 */
export function hasCodexSession(threadId: string, home: string): boolean {
  return findCodexRollout(home, threadId) !== undefined
}

/** 계정 전환 시 Codex thread 기록(rollout)을 새 계정 폴더의 같은 위치로 복사한다(인증 정보는 건드리지 않는다). 원본이 없으면 false */
export function transferCodexSession(threadId: string, fromHome: string, toHome: string): boolean {
  const rel = findCodexRollout(fromHome, threadId)
  if (!rel) return false
  const dest = path.join(toHome, 'sessions', rel)
  fs.mkdirSync(path.dirname(dest), { recursive: true })
  fs.copyFileSync(path.join(fromHome, 'sessions', rel), dest)
  return true
}
