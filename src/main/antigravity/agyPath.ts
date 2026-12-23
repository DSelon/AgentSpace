import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'

const envValue = (env: NodeJS.ProcessEnv, name: string): string | undefined => {
  const key = Object.keys(env).find((k) => k.toLowerCase() === name.toLowerCase())
  return key ? env[key] : undefined
}

const isFile = (file: string): boolean => {
  try {
    return fs.statSync(file).isFile()
  } catch {
    return false
  }
}

/**
 * 동봉한 agy가 있을 수 있는 곳: 설치 파일은 resources/agy, 소스 실행은 scripts/fetch-agy.mjs가 받아 둔 node_modules/.cache/agy.
 * 버전·해시는 그 스크립트에 고정돼 있다
 */
export function bundledAgyPaths(): string[] {
  if (process.platform !== 'win32') return []
  const out = process.resourcesPath ? [path.join(process.resourcesPath, 'agy', 'agy.exe')] : []
  try {
    const electron = createRequire(import.meta.url).resolve('electron/package.json')
    out.push(path.join(path.dirname(electron), '..', '.cache', 'agy', 'agy.exe'))
  } catch {
    // 설치된 앱에는 electron 패키지가 없다
  }
  return out
}

/** 동봉한 agy는 버전을 고정해야 하고 사용자의 설치본(%LOCALAPPDATA%\agy)을 건드리면 안 되므로 자체 업데이트를 끈다. 다른 agy는 그대로 둔다 */
export function agyEnv(exe: string | undefined, env: NodeJS.ProcessEnv, bundled: readonly string[] = bundledAgyPaths()): NodeJS.ProcessEnv {
  return exe && bundled.includes(exe) ? { ...env, AGY_CLI_DISABLE_AUTO_UPDATE: 'true' } : env
}

/**
 * agy 실행 파일을 동봉본(Claude·Codex와 같은 순서), PATH, 공식 설치 위치 순으로 찾는다. 없으면 undefined.
 * Windows의 PATH에서는 spawn으로 바로 실행할 수 있는 agy.exe만 찾는다(.cmd·.bat은 EINVAL로 실패한다).
 * 공식 설치 위치는 Windows의 %LOCALAPPDATA%\agy\bin\agy.exe다
 */
export function findAgy(env: NodeJS.ProcessEnv = process.env, bundled: readonly string[] = bundledAgyPaths()): string | undefined {
  const own = bundled.find(isFile)
  if (own) return own
  const dirs = (envValue(env, 'PATH') ?? '').split(path.delimiter).filter(Boolean)
  const exts = process.platform === 'win32' ? ['.exe'] : ['']
  for (const dir of dirs) {
    for (const ext of exts) {
      const file = path.join(dir.replace(/^"|"$/g, ''), `agy${ext}`)
      if (isFile(file)) return file
    }
  }
  if (process.platform === 'win32') {
    const localAppData = envValue(env, 'LOCALAPPDATA')
    if (localAppData) {
      const file = path.join(localAppData.replace(/^"|"$/g, ''), 'agy', 'bin', 'agy.exe')
      if (isFile(file)) return file
    }
  }
  return undefined
}

const CACHE_MS = 3000
let cached: { at: number; found: string | undefined } | undefined

/** agy 실행 파일 위치(짧게 캐시한다: 스냅샷마다 PATH를 훑지 않도록). 설치 직후 바로 반영되도록 몇 초만 유지 */
export function resolveAgy(): string | undefined {
  const now = Date.now()
  if (!cached || now - cached.at > CACHE_MS) cached = { at: now, found: findAgy() }
  return cached.found
}

export function isAgyInstalled(): boolean {
  return resolveAgy() !== undefined
}

/** 캐시를 비운다(테스트와 설치 확인 재시도용) */
export function resetAgyCache(): void {
  cached = undefined
}

/** agy가 없을 때 사용자에게 보이는 안내(계정 추가·에이전트 생성에서 같은 문구) */
export const AGY_MISSING_MESSAGE = '설치 필요: Antigravity CLI(agy)를 설치하세요.'
