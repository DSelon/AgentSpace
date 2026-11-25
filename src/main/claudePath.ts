import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'

/** 패키지 앱에서 asar 안 경로는 외부 프로세스로 실행할 수 없으므로, asarUnpack으로 풀어 둔 경로로 바꾼다. */
export function toUnpackedPath(p: string): string {
  return p.replace(/([\\/])app\.asar(?=[\\/])/, '$1app.asar.unpacked')
}

/**
 * claude 실행 파일 위치. PATH에 없어도 되도록 순서대로 찾는다:
 * 1) Agent SDK가 번들한 바이너리(에이전트 실행과 같은 버전) 2) 설치 경로(~/.local/bin) 3) PATH의 'claude'
 */
export function resolveClaudePath(): string {
  const exe = process.platform === 'win32' ? 'claude.exe' : 'claude'
  try {
    const pkg = createRequire(import.meta.url).resolve(`@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}/package.json`)
    const bundled = toUnpackedPath(path.join(path.dirname(pkg), exe))
    if (fs.existsSync(bundled)) return bundled
  } catch {
    // 번들 패키지가 없으면 다음 후보
  }
  const installed = path.join(os.homedir(), '.local', 'bin', exe)
  return fs.existsSync(installed) ? installed : 'claude'
}
