import fs from 'node:fs'
import path from 'node:path'
import { isInside, toProjectRel } from '../../core/paths'

/** 심볼릭 링크 등으로 프로젝트 밖을 가리키지 않는지: 존재하는 가장 가까운 상위 경로의 실제 경로로 검사 */
export async function assertRealInside(root: string, abs: string): Promise<void> {
  const realRoot = await fs.promises.realpath(root)
  let probe = abs
  for (;;) {
    try {
      const real = await fs.promises.realpath(probe)
      if (!isInside(realRoot, real)) throw new Error('프로젝트 폴더 밖의 경로는 사용할 수 없습니다.')
      return
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
      const parent = path.dirname(probe)
      if (parent === probe) throw e
      probe = parent
    }
  }
}

/**
 * 에이전트 도구가 준 경로를 트리(FileNode.rel)와 같은 키로 맞춘다. Windows에서는 경로 대소문자가 달라도 같은 파일이므로
 * 실제 파일 시스템의 표기(realpath.native)로 바꿔 키가 어긋나지 않게 한다. 실패하면 입력 표기를 그대로 쓴다.
 */
export function trackedRel(project: string, p: string): string | undefined {
  const plain = toProjectRel(project, p)
  if (plain === undefined) return undefined
  try {
    const realRoot = fs.realpathSync.native(project)
    const realFile = fs.realpathSync.native(path.resolve(project, p))
    return toProjectRel(realRoot, realFile) ?? plain
  } catch {
    return plain
  }
}
