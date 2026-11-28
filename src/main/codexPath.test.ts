import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { resolveCodexEnvPath, resolveCodexPath } from './codexPath'

describe('resolveCodexPath', () => {
  it('@openai/codex 플랫폼 패키지에 번들된 실행 파일을 찾는다(PATH에 codex가 없어도)', () => {
    const p = resolveCodexPath()
    expect(path.isAbsolute(p)).toBe(true)
    expect(fs.existsSync(p)).toBe(true)
    expect(path.basename(p).toLowerCase()).toMatch(/^codex(\.exe)?$/)
  })
  it('번들 보조 실행 파일(rg) 폴더를 PATH 앞에 붙인다', () => {
    const env = resolveCodexEnvPath({ PATH: 'X' })
    const key = Object.keys(env).find((k) => k.toLowerCase() === 'path')!
    expect(env[key]!.endsWith(`${path.delimiter}X`)).toBe(true)
    expect(env[key]!).toContain('codex-path')
  })
})
