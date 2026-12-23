import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { agyEnv, bundledAgyPaths, findAgy } from './agyPath'

const emptyLocalAppData = (): string => fs.mkdtempSync(path.join(os.tmpdir(), 'agy-local-empty-'))

describe('동봉한 agy', () => {
  it.runIf(process.platform === 'win32')('동봉본이 있으면 PATH·공식 설치 위치보다 먼저 쓰고, 없을 때만 그것들을 찾는다', () => {
    const resources = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-res-'))
    const pathDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-path-'))
    const own = path.join(resources, 'agy.exe')
    const fromPath = path.join(pathDir, 'agy.exe')
    fs.writeFileSync(fromPath, '')
    expect(findAgy({ PATH: pathDir }, [own])).toBe(fromPath)
    fs.writeFileSync(own, '')
    expect(findAgy({ PATH: pathDir }, [own])).toBe(own)
  })

  it.runIf(process.platform === 'win32')('설치 파일(resources/agy)과 소스 실행(node_modules/.cache/agy) 위치를 모두 본다', () => {
    const prev = process.resourcesPath
    Object.defineProperty(process, 'resourcesPath', { value: 'C:\\app\\resources', configurable: true })
    try {
      const found = bundledAgyPaths()
      expect(found[0]).toBe(path.join('C:\\app\\resources', 'agy', 'agy.exe'))
      expect(found[1]).toMatch(/node_modules[\\/]\.cache[\\/]agy[\\/]agy\.exe$/)
    } finally {
      Object.defineProperty(process, 'resourcesPath', { value: prev, configurable: true })
    }
  })

  it('동봉본을 실행할 때만 자체 업데이트를 끈다', () => {
    expect(agyEnv('C:\\own\\agy.exe', { A: '1' }, ['C:\\own\\agy.exe'])).toEqual({ A: '1', AGY_CLI_DISABLE_AUTO_UPDATE: 'true' })
    expect(agyEnv('C:\\user\\agy.exe', { A: '1' }, ['C:\\own\\agy.exe'])).toEqual({ A: '1' })
    expect(agyEnv(undefined, { A: '1' }, ['C:\\own\\agy.exe'])).toEqual({ A: '1' })
  })
})

describe('findAgy', () => {
  it('PATH의 폴더에서 agy 실행 파일을 찾고, 없으면 undefined(설치 필요)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-path-'))
    const local = emptyLocalAppData()
    const exe = path.join(dir, process.platform === 'win32' ? 'agy.exe' : 'agy')
    expect(findAgy({ PATH: dir, LOCALAPPDATA: local }, [])).toBeUndefined()
    fs.writeFileSync(exe, '')
    expect(findAgy({ PATH: ['/nonexistent', dir].join(path.delimiter), LOCALAPPDATA: local }, [])).toBe(exe)
    expect(findAgy({ PATH: '', LOCALAPPDATA: local }, [])).toBeUndefined()
  })

  it.runIf(process.platform === 'win32')('Windows에서 spawn이 실패하는 .cmd·.bat은 찾지 않는다', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-path-'))
    const local = emptyLocalAppData()
    for (const name of ['agy.cmd', 'agy.bat', 'agy']) fs.writeFileSync(path.join(dir, name), '')
    expect(findAgy({ PATH: dir, LOCALAPPDATA: local }, [])).toBeUndefined()
  })

  it.runIf(process.platform === 'win32')('PATH에 없으면 %LOCALAPPDATA%\\agy\\bin\\agy.exe를 찾고, 둘 다 있으면 PATH를 우선한다', () => {
    const pathDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-path-'))
    const local = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-local-'))
    const installed = path.join(local, 'agy', 'bin', 'agy.exe')
    fs.mkdirSync(path.dirname(installed), { recursive: true })
    fs.writeFileSync(installed, '')

    expect(findAgy({ PATH: pathDir, LOCALAPPDATA: local }, [])).toBe(installed)
    expect(findAgy({ PATH: '', localappdata: local }, [])).toBe(installed)
    expect(findAgy({ PATH: '', LOCALAPPDATA: '' }, [])).toBeUndefined()

    const fromPath = path.join(pathDir, 'agy.exe')
    fs.writeFileSync(fromPath, '')
    expect(findAgy({ PATH: pathDir, LOCALAPPDATA: local }, [])).toBe(fromPath)
  })
})
