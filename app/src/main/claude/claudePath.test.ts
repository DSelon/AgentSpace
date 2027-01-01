import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { toUnpackedPath } from './claudePath'

describe('toUnpackedPath', () => {
  it('asar 안 경로를 app.asar.unpacked로 바꾼다', () => {
    expect(toUnpackedPath('C:\\App\\resources\\app.asar\\node_modules\\x\\claude.exe')).toBe('C:\\App\\resources\\app.asar.unpacked\\node_modules\\x\\claude.exe')
    expect(toUnpackedPath('/a/resources/app.asar/node_modules/x/claude')).toBe('/a/resources/app.asar.unpacked/node_modules/x/claude')
  })
  it('asar가 아닌 경로와 이미 풀린 경로는 그대로 둔다', () => {
    expect(toUnpackedPath('C:\\p\\node_modules\\x\\claude.exe')).toBe('C:\\p\\node_modules\\x\\claude.exe')
    expect(toUnpackedPath('C:\\App\\resources\\app.asar.unpacked\\x\\claude.exe')).toBe('C:\\App\\resources\\app.asar.unpacked\\x\\claude.exe')
  })
})

describe('SDK query 호출', () => {
  it('query를 쓰는 모든 main 파일이 pathToClaudeCodeExecutable을 넘긴다(패키지 앱에서 asar 경로 실행 실패 방지)', () => {
    const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
    const users = fs.readdirSync(dir, { recursive: true }).map((f) => String(f).replaceAll('\\', '/')).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts') && /\bquery\(/.test(fs.readFileSync(path.join(dir, f), 'utf8')))
    expect(users.sort()).toEqual(['claude/accountService.ts', 'claude/adapter.ts', 'claude/commandService.ts'])
    for (const f of users) expect(fs.readFileSync(path.join(dir, f), 'utf8'), f).toMatch(/pathToClaudeCodeExecutable:\s*resolveClaudePath\(\)/)
  })
})
