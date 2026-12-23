import { useEffect, useMemo, useRef, useState } from 'react'
import type { FileNode } from '../../../shared/types'
import { graftLazy, pendingLazy } from '../../treeGraft'

/** 파일 트리를 읽는다. node_modules·.git 같은 지연 폴더는 처음 펼칠 때 그 층만 읽어 끼워 넣는다. version이 바뀌면 다시 읽는다 */
export function useTreeData(hasProject: boolean, version: number, expanded: Set<string>): FileNode[] {
  const [baseTree, setTree] = useState<FileNode[]>([])
  /** 펼쳐서 읽은 지연 폴더(node_modules·.git 등)의 내용 */
  const [lazyKids, setLazyKids] = useState<Record<string, FileNode[]>>({})
  const loadingLazy = useRef(new Set<string>())

  useEffect(() => {
    if (!hasProject) {
      setTree([])
      setLazyKids({})
      return
    }
    void window.api.fileTree().then((t) => {
      setTree(t)
      // 구조가 바뀌었을 수 있으니 이미 읽은 지연 폴더도 다시 읽는다(그동안은 이전 내용을 보여 준다)
      for (const rel of Object.keys(lazyRef.current)) void window.api.fileChildren(rel).then((kids) => setLazyKids((prev) => (rel in prev ? { ...prev, [rel]: kids } : prev)))
    })
  }, [version, hasProject])

  const lazyRef = useRef(lazyKids)
  lazyRef.current = lazyKids
  const tree = useMemo(() => graftLazy(baseTree, lazyKids), [baseTree, lazyKids])
  // 펼친 지연 폴더는 처음 펼칠 때 내용을 읽는다
  useEffect(() => {
    for (const rel of pendingLazy(tree, expanded, lazyKids)) {
      if (loadingLazy.current.has(rel)) continue
      loadingLazy.current.add(rel)
      void window.api
        .fileChildren(rel)
        .then((kids) => setLazyKids((prev) => ({ ...prev, [rel]: kids })))
        .finally(() => loadingLazy.current.delete(rel))
    }
  }, [tree, expanded, lazyKids])

  return tree
}
