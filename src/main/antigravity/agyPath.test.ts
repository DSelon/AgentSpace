import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { findAgy } from './agyPath'

describe('findAgy', () => {
  it('PATH의 폴더에서 agy 실행 파일을 찾고, 없으면 undefined(설치 필요)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-path-'))
    const exe = path.join(dir, process.platform === 'win32' ? 'agy.exe' : 'agy')
    expect(findAgy({ PATH: dir })).toBeUndefined()
    fs.writeFileSync(exe, '')
    expect(findAgy({ PATH: ['/nonexistent', dir].join(path.delimiter) })).toBe(exe)
    expect(findAgy({ PATH: '' })).toBeUndefined()
  })

  it.runIf(process.platform === 'win32')('Windows에서 spawn이 실패하는 .cmd·.bat은 찾지 않는다', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-path-'))
    for (const name of ['agy.cmd', 'agy.bat', 'agy']) fs.writeFileSync(path.join(dir, name), '')
    expect(findAgy({ PATH: dir })).toBeUndefined()
  })
})
