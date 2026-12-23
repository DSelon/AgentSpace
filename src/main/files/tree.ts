import fs from 'node:fs'
import path from 'node:path'
import { isHeavyDirName, isHeavyRel, isInside, resolveInside } from '../../core/paths'
import type { FileNode } from '../../shared/types'
import { assertRealInside } from './realPath'

const MAX_TREE_ENTRIES = 5000

/**
 * 프로젝트의 파일 트리. 항목 수에 한도(MAX_TREE_ENTRIES)가 있어 깊이 우선으로 훑으면 앞 폴더가 한도를 다 써서 뒤 폴더가 통째로 빠진다.
 * 그래서 얕은 층부터 훑고, 한 층에서는 항목이 적은 폴더부터 남은 한도를 균등하게 나눠 준다(작은 폴더는 항상 다 보인다).
 * 심볼릭 링크는 가리키는 대상의 종류로 보여 주고(프로젝트 밖·순환은 내용을 펼치지 않는다), 숨기는 항목은 없다.
 * 다만 node_modules·.git은 항목 하나로만 세고 내용은 읽지 않는다(lazy). 수만 개라 한도를 잠식하고 스캔이 느려지므로 펼칠 때 children()으로 읽는다.
 */
export async function tree(project: string): Promise<FileNode[]> {
  const realRoot = await fs.promises.realpath(project).catch(() => project)
  const seen = new Set<string>([realRoot])
  const top: FileNode[] = []
  let left = MAX_TREE_ENTRIES
  let level: { rel: string; nodes: FileNode[] }[] = [{ rel: '', nodes: top }]
  while (level.length > 0 && left > 0) {
    const read = await Promise.all(
      level.map(async (dir) => {
        const entries = await fs.promises.readdir(path.join(project, dir.rel), { withFileTypes: true }).catch(() => [] as fs.Dirent[])
        return { dir, entries }
      })
    )
    const order = [...read].sort((x, y) => x.entries.length - y.entries.length)
    const next: typeof level = []
    for (let i = 0; i < order.length; i++) {
      const { dir, entries } = order[i]
      const quota = Math.min(entries.length, Math.floor(left / (order.length - i)))
      left -= quota
      entries.sort((x, y) => Number(y.isDirectory()) - Number(x.isDirectory()) || x.name.localeCompare(y.name))
      for (const entry of entries.slice(0, quota)) {
        const rel = dir.rel ? `${dir.rel}/${entry.name}` : entry.name
        let isDir = entry.isDirectory()
        let isFile = entry.isFile()
        let expand = isDir
        if ((isDir || entry.isSymbolicLink()) && isHeavyDirName(entry.name)) {
          dir.nodes.push({ name: entry.name, rel, isDir: true, lazy: true })
          continue
        }
        if (entry.isSymbolicLink()) {
          const st = await fs.promises.stat(path.join(project, rel)).catch(() => undefined)
          if (!st) continue // 끊어진 링크
          isDir = st.isDirectory()
          isFile = st.isFile()
          const real = isDir ? await fs.promises.realpath(path.join(project, rel)).catch(() => undefined) : undefined
          expand = !!real && isInside(realRoot, real) && !seen.has(real)
          if (real && expand) seen.add(real)
        }
        if (!isDir && !isFile) continue
        if (isDir) {
          const node: FileNode = { name: entry.name, rel, isDir: true, children: [] }
          dir.nodes.push(node)
          if (expand) next.push({ rel, nodes: node.children! })
        } else {
          dir.nodes.push({ name: entry.name, rel, isDir: false })
        }
      }
    }
    for (const { dir } of read) dir.nodes.sort((x, y) => Number(y.isDir) - Number(x.isDir) || x.name.localeCompare(y.name))
    level = next
  }
  return top
}

/**
 * 지연 폴더(lazy)의 한 층을 읽는다. 하위 폴더는 다시 lazy라 한 번에 한 층씩만 읽는다.
 * 심볼릭 링크는 tree()와 같이 대상 종류로 보이고, 프로젝트 밖 폴더이거나 읽을 수 없으면 빈 목록이다. 항목은 MAX_TREE_ENTRIES개까지.
 */
export async function children(project: string, rel: string): Promise<FileNode[]> {
  try {
    const abs = resolveInside(project, rel)
    await assertRealInside(project, abs)
    const entries = await fs.promises.readdir(abs, { withFileTypes: true })
    const nodes = await Promise.all(
      entries.map(async (entry): Promise<FileNode | undefined> => {
        const childRel = rel ? `${rel}/${entry.name}` : entry.name
        let isDir = entry.isDirectory()
        let isFile = entry.isFile()
        if (entry.isSymbolicLink()) {
          const st = await fs.promises.stat(path.join(abs, entry.name)).catch(() => undefined)
          if (!st) return undefined
          isDir = st.isDirectory()
          isFile = st.isFile()
        }
        if (isDir) return { name: entry.name, rel: childRel, isDir: true, lazy: true }
        return isFile ? { name: entry.name, rel: childRel, isDir: false } : undefined
      })
    )
    return nodes
      .filter((n): n is FileNode => !!n)
      .sort((x, y) => Number(y.isDir) - Number(x.isDir) || x.name.localeCompare(y.name))
      .slice(0, MAX_TREE_ENTRIES)
  } catch {
    return []
  }
}

/** 경로(rel)가 가리키는 항목 아래의 파일들과 폴더들(자신 포함)을 {rel}로. 파일이면 자신 하나 */
export function entriesUnder(abs: string, rel: string, top = true): { files: string[]; dirs: string[] } {
  const none = { files: [], dirs: [] }
  const stat = fs.lstatSync(abs, { throwIfNoEntry: false })
  if (!stat) return none
  if (!stat.isDirectory()) return isHeavyRel(rel) ? none : { files: [rel], dirs: [] }
  if (isHeavyRel(rel) && !top) return none // node_modules·.git 안은 항목마다 이력을 남기지 않는다(수만 개, 감시도 무시)
  const out = { files: [] as string[], dirs: [rel] }
  if (isHeavyRel(rel)) return out
  for (const n of fs.readdirSync(abs)) {
    const sub = entriesUnder(path.join(abs, n), `${rel}/${n}`, false)
    out.files.push(...sub.files)
    out.dirs.push(...sub.dirs)
  }
  return out
}
