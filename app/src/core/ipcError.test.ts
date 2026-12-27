import { describe, expect, it } from 'vitest'
import { stripIpcError } from './ipcError'

describe('stripIpcError', () => {
  it('IPC 접두사를 떼고 안내 문구만 남긴다', () => {
    expect(stripIpcError("Error invoking remote method 'createAgent': Error: 설치 필요: agy")).toBe('설치 필요: agy')
    expect(stripIpcError("Error invoking remote method 'addAccount': 실패")).toBe('실패')
    expect(stripIpcError('그냥 오류')).toBe('그냥 오류')
  })
})
