import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { findAgy } from './agyPath'

const emptyLocalAppData = (): string => fs.mkdtempSync(path.join(os.tmpdir(), 'agy-local-empty-'))

describe('findAgy', () => {
  it('PATH의 폴더에서 agy 실행 파일을 찾고, 없으면 undefined(설치 필요)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-path-'))
    const local = emptyLocalAppData()
    const exe = path.join(dir, process.platform === 'win32' ? 'agy.exe' : 'agy')
    expect(findAgy({ PATH: dir, LOCALAPPDATA: local })).toBeUndefined()
    fs.writeFileSync(exe, '')
    expect(findAgy({ PATH: ['/nonexistent', dir].join(path.delimiter), LOCALAPPDATA: local })).toBe(exe)
    expect(findAgy({ PATH: '', LOCALAPPDATA: local })).toBeUndefined()
  })

  it.runIf(process.platform === 'win32')('Windows에서 spawn이 실패하는 .cmd·.bat은 찾지 않는다', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-path-'))
    const local = emptyLocalAppData()
    for (const name of ['agy.cmd', 'agy.bat', 'agy']) fs.writeFileSync(path.join(dir, name), '')
    expect(findAgy({ PATH: dir, LOCALAPPDATA: local })).toBeUndefined()
  })

  it.runIf(process.platform === 'win32')('PATH에 없으면 %LOCALAPPDATA%\\agy\\bin\\agy.exe를 찾고, 둘 다 있으면 PATH를 우선한다', () => {
    const pathDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-path-'))
    const local = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-local-'))
    const installed = path.join(local, 'agy', 'bin', 'agy.exe')
    fs.mkdirSync(path.dirname(installed), { recursive: true })
    fs.writeFileSync(installed, '')

    expect(findAgy({ PATH: pathDir, LOCALAPPDATA: local })).toBe(installed)
    expect(findAgy({ PATH: '', localappdata: local })).toBe(installed)
    expect(findAgy({ PATH: '', LOCALAPPDATA: '' })).toBeUndefined()

    const fromPath = path.join(pathDir, 'agy.exe')
    fs.writeFileSync(fromPath, '')
    expect(findAgy({ PATH: pathDir, LOCALAPPDATA: local })).toBe(fromPath)
  })
})
