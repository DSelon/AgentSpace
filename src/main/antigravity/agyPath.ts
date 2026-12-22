import fs from 'node:fs'
import path from 'node:path'

/** PATH에서 agy 실행 파일을 찾는다(Windows는 spawn으로 바로 실행할 수 있는 agy.exe만. .cmd·.bat은 EINVAL로 실패한다). 없으면 undefined. Antigravity CLI는 npm으로 배포되지 않아 번들하지 않는다 */
export function findAgy(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const key = Object.keys(env).find((k) => k.toLowerCase() === 'path') ?? 'PATH'
  const dirs = (env[key] ?? '').split(path.delimiter).filter(Boolean)
  const exts = process.platform === 'win32' ? ['.exe'] : ['']
  for (const dir of dirs) {
    for (const ext of exts) {
      const file = path.join(dir.replace(/^"|"$/g, ''), `agy${ext}`)
      try {
        if (fs.statSync(file).isFile()) return file
      } catch {
        /* 다음 후보 */
      }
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
export const AGY_MISSING_MESSAGE = '설치 필요: Antigravity CLI(agy)를 설치하고 PATH에 추가하세요.'
