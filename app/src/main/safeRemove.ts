import fs from 'node:fs'
import path from 'node:path'

/**
 * 재귀 삭제. 심볼릭 링크·junction은 연결만 끊고 대상 내용은 지우지 않는다.
 * Electron 45(Node 24)의 fs.rm({recursive})은 Windows junction을 따라가 대상 내용까지 지우므로 직접 순회한다.
 * 없는 경로는 무시한다(force).
 */
function unlinkLink(p: string): void {
  try {
    fs.unlinkSync(p)
  } catch {
    fs.rmdirSync(p) // Windows junction은 unlink가 안 될 수 있다. rmdir은 연결만 지운다
  }
}

export function removeSafeSync(target: string): void {
  let st: fs.Stats
  try {
    st = fs.lstatSync(target)
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return
    throw e
  }
  if (st.isSymbolicLink()) return unlinkLink(target)
  if (!st.isDirectory()) return fs.unlinkSync(target)
  for (const name of fs.readdirSync(target)) removeSafeSync(path.join(target, name))
  fs.rmdirSync(target)
}

export async function removeSafe(target: string): Promise<void> {
  let st: fs.Stats
  try {
    st = await fs.promises.lstat(target)
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return
    throw e
  }
  if (st.isSymbolicLink()) return unlinkLink(target)
  if (!st.isDirectory()) return fs.promises.unlink(target)
  for (const name of await fs.promises.readdir(target)) await removeSafe(path.join(target, name))
  await fs.promises.rmdir(target)
}
