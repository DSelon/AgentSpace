import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { toUnpackedPath } from '../claude/claudePath'

/** @openai/codex 플랫폼 패키지의 대상 triple(패키지 안 vendor 폴더 이름) */
const TRIPLES: Record<string, string> = {
  'win32-x64': 'x86_64-pc-windows-msvc',
  'win32-arm64': 'aarch64-pc-windows-msvc',
  'darwin-x64': 'x86_64-apple-darwin',
  'darwin-arm64': 'aarch64-apple-darwin',
  'linux-x64': 'x86_64-unknown-linux-musl',
  'linux-arm64': 'aarch64-unknown-linux-musl'
}

function vendorDir(): string | undefined {
  const key = `${process.platform}-${process.arch}`
  const triple = TRIPLES[key]
  if (!triple) return undefined
  try {
    const pkg = createRequire(import.meta.url).resolve(`@openai/codex-${key}/package.json`)
    return toUnpackedPath(path.join(path.dirname(pkg), 'vendor', triple))
  } catch {
    return undefined
  }
}

/**
 * codex 실행 파일 위치. PATH에 없어도 되도록 @openai/codex가 설치한 플랫폼 바이너리(npm 의존성)를 먼저 쓰고,
 * 없으면 PATH의 'codex'를 쓴다.
 */
export function resolveCodexPath(): string {
  const exe = process.platform === 'win32' ? 'codex.exe' : 'codex'
  const dir = vendorDir()
  const bundled = dir && path.join(dir, 'bin', exe)
  return bundled && fs.existsSync(bundled) ? bundled : 'codex'
}

/** 번들한 codex가 함께 쓰는 보조 실행 파일(rg 등) 폴더를 PATH 앞에 붙인 환경변수 */
export function resolveCodexEnvPath(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const dir = vendorDir()
  const extra = dir && path.join(dir, 'codex-path')
  if (!extra || !fs.existsSync(extra)) return env
  const key = Object.keys(env).find((k) => k.toLowerCase() === 'path') ?? 'PATH'
  return { ...env, [key]: `${extra}${path.delimiter}${env[key] ?? ''}` }
}
