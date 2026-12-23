import fs from 'node:fs'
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

/** PATH에서 agy 실행 파일을 찾고(Windows는 spawn으로 바로 실행할 수 있는 agy.exe만. .cmd·.bat은 EINVAL로 실패한다), 없으면 Windows 공식 설치 위치(%LOCALAPPDATA%\agy\bin\agy.exe)를 확인한다. 없으면 undefined. Antigravity CLI는 npm으로 배포되지 않아 번들하지 않는다 */
export function findAgy(env: NodeJS.ProcessEnv = process.env): string | undefined {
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
