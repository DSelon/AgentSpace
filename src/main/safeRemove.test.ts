import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { removeSafe, removeSafeSync } from './safeRemove'

let base: string
let target: string
let tree: string

beforeEach(() => {
  fs.mkdirSync(path.join(process.cwd(), '.scratch'), { recursive: true })
  base = fs.mkdtempSync(path.join(process.cwd(), '.scratch', 'sr-'))
  target = path.join(base, 'target')
  tree = path.join(base, 'tree')
  fs.mkdirSync(path.join(target, 'sub'), { recursive: true })
  fs.writeFileSync(path.join(target, 'SKILL.md'), 'keep')
  fs.writeFileSync(path.join(target, 'sub', 'a.txt'), 'keep')
  fs.mkdirSync(path.join(tree, 'nested'), { recursive: true })
  fs.writeFileSync(path.join(tree, 'nested', 'f.txt'), 'x')
  fs.symlinkSync(target, path.join(tree, 'nested', 'link'), 'junction')
})
afterEach(() => {
  // 테스트 정리도 링크를 따라가지 않도록 안전 삭제를 쓴다
  removeSafeSync(base)
})

describe('removeSafe', () => {
  it('동기: junction은 연결만 끊고 대상 내용은 남긴다', () => {
    removeSafeSync(tree)
    expect(fs.existsSync(tree)).toBe(false)
    expect(fs.readFileSync(path.join(target, 'SKILL.md'), 'utf8')).toBe('keep')
    expect(fs.readFileSync(path.join(target, 'sub', 'a.txt'), 'utf8')).toBe('keep')
  })

  it('비동기: junction은 연결만 끊고 대상 내용은 남긴다', async () => {
    await removeSafe(tree)
    expect(fs.existsSync(tree)).toBe(false)
    expect(fs.readFileSync(path.join(target, 'sub', 'a.txt'), 'utf8')).toBe('keep')
  })

  it('경로 자체가 junction이어도 연결만 지운다', () => {
    const link = path.join(base, 'direct')
    fs.symlinkSync(target, link, 'junction')
    removeSafeSync(link)
    expect(fs.existsSync(link)).toBe(false)
    expect(fs.existsSync(path.join(target, 'SKILL.md'))).toBe(true)
  })

  it('없는 경로와 일반 파일도 처리한다', async () => {
    removeSafeSync(path.join(base, 'none'))
    await removeSafe(path.join(base, 'none'))
    const f = path.join(base, 'f.txt')
    fs.writeFileSync(f, 'x')
    await removeSafe(f)
    expect(fs.existsSync(f)).toBe(false)
  })
})
