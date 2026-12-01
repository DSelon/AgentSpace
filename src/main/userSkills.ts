import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/** 계정 쪽에서 따로 관리하는 항목. 사용자 폴더에 같은 이름이 있어도 건드리지 않는다 */
const RESERVED = new Set(['synced', '.trash'])
/** 앱이 복사한 항목 이름 목록(사용자가 둔 것과 구분하는 표식) */
const MANIFEST = '.agentspace-copies.json'

function readManifest(dest: string): string[] {
  try {
    const v: unknown = JSON.parse(fs.readFileSync(path.join(dest, MANIFEST), 'utf8'))
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
  } catch {
    return []
  }
}

function lstat(p: string): fs.Stats | undefined {
  try {
    return fs.lstatSync(p)
  } catch {
    return undefined
  }
}

/**
 * 사용자 폴더(~/.claude/skills 등)의 스킬을 계정 폴더의 skills/에 연결한다. 계정마다 설정 폴더가 달라 사용자 스킬이 안 보이기 때문이다.
 * 폴더는 junction으로 잇고(권한 불필요), 실패하거나 파일이면 복사한다. 계정 폴더에 이미 있는 같은 이름은 그대로 둔다.
 * 사용자 폴더는 읽기만 한다. 여러 번 불러도 같은 결과이고, 실패해도 예외 대신 false를 돌려준다.
 */
export function syncUserSkills(srcDir: string, destDir: string): boolean {
  try {
    if (!fs.statSync(srcDir, { throwIfNoEntry: false })?.isDirectory()) return true
    fs.mkdirSync(destDir, { recursive: true })
    const names = fs.readdirSync(srcDir).filter((n) => !n.startsWith('.') && !RESERVED.has(n))
    const copies = new Set(readManifest(destDir))
    const next = new Set<string>()
    let ok = true
    for (const name of names) {
      try {
        const from = path.join(srcDir, name)
        const to = path.join(destDir, name)
        const existing = lstat(to)
        if (existing && !(copies.has(name) && !existing.isSymbolicLink())) continue // 계정 쪽 것 우선(연결은 이미 만든 것)
        const real = fs.realpathSync(from)
        if (fs.statSync(real).isDirectory()) {
          try {
            fs.symlinkSync(real, to, 'junction')
            continue
          } catch {
            // 연결 실패 → 복사
          }
        }
        if (existing) fs.rmSync(to, { recursive: true, force: true })
        fs.cpSync(real, to, { recursive: true })
        next.add(name)
      } catch (e) {
        ok = false
        console.warn('[userSkills]', name, (e as Error).message)
      }
    }
    for (const name of copies) {
      if (!names.includes(name) && lstat(path.join(destDir, name)) && !RESERVED.has(name)) fs.rmSync(path.join(destDir, name), { recursive: true, force: true })
    }
    // 사라진 스킬을 가리키는 연결 정리(연결 자체만 지운다)
    for (const name of fs.readdirSync(destDir)) {
      const p = path.join(destDir, name)
      if (lstat(p)?.isSymbolicLink() && !fs.existsSync(p) && !RESERVED.has(name)) fs.unlinkSync(p)
    }
    if (next.size > 0 || copies.size > 0) fs.writeFileSync(path.join(destDir, MANIFEST), JSON.stringify([...next]))
    return ok
  } catch (e) {
    console.warn('[userSkills]', (e as Error).message)
    return false
  }
}

/** 계정 폴더(configDir)가 이미 있으면 사용자 스킬을 연결한다. 로그인 전 폴더는 만들지 않는다 */
export function syncAccountSkills(configDir: string, userDirName: '.claude' | '.codex', home = os.homedir()): void {
  if (!fs.existsSync(configDir)) return
  syncUserSkills(path.join(home, userDirName, 'skills'), path.join(configDir, 'skills'))
}
