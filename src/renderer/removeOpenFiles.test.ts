import { describe, expect, it } from 'vitest'
import { removeOpenFiles } from './removeOpenFiles'

describe('removeOpenFiles', () => {
  it('연속으로 지워도 앞선 삭제 결과 위에서 계산하면 모두 닫힌다', () => {
    const r1 = removeOpenFiles(['a.ts', 'b.ts', 'c.ts'], 'a.ts', 'a.ts')
    const r2 = removeOpenFiles(r1.rest, r1.active, 'b.ts')
    expect(r2.rest).toEqual(['c.ts'])
    expect(r2.active).toBe('c.ts')
  })
  it('폴더를 지우면 아래 열린 파일도 닫고, 활성 파일이 아니면 활성은 유지', () => {
    expect(removeOpenFiles(['d/x.ts', 'y.ts'], 'y.ts', 'd')).toEqual({ rest: ['y.ts'], active: 'y.ts' })
  })
})
