import { useState, type Dispatch, type SetStateAction } from 'react'
import { stripIpcError } from '../../../core/ipcError'
import { movedPath, topLevel, underPath } from '../../paths'
import type { FileNode } from '../../../shared/types'
import { useDialogs } from '../Dialogs'

/** 이름을 입력하는 중인 행: 새 항목(parent 폴더 안) 또는 이름 바꾸기 */
type Edit = { kind: 'new'; parent: string; isDir: boolean } | { kind: 'rename'; rel: string }
/** 잘라내기·복사해 둔 경로 */
interface Clip {
  rels: string[]
  cut: boolean
}

const parentOf = (rel: string): string => (rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '')
const errText = (e: unknown): string => stripIpcError((e as Error).message)
const DIRTY_MSG = '저장하지 않은 변경이 있는 파일이 열려 있습니다. 저장한 뒤 다시 시도하세요.'

interface Options {
  setExpanded: Dispatch<SetStateAction<Set<string>>>
  clearSelection(): void
  hasDirtyUnder(rel: string): boolean
  onMoved(from: string, to: string): void
  onRemoved(rel: string): void
}

/** 파일 디렉토리의 파일 동작: 새로 만들기, 이름 바꾸기, 이동·복사(붙여넣기·끌어 놓기), 삭제 */
export function useTreeActions({ setExpanded, clearSelection, hasDirtyUnder, onMoved, onRemoved }: Options) {
  const [edit, setEdit] = useState<Edit>()
  const [clip, setClip] = useState<Clip>()
  const { notify, ask } = useDialogs()

  const expand = (rel: string): void => setExpanded((prev) => new Set(prev).add(rel))
  const remapExpanded = (from: string, to: string): void => setExpanded((prev) => new Set([...prev].map((r) => movedPath(r, from, to))))
  /** 잘라내기·복사해 둔 것 중에 rel(폴더면 아래 전체)이 있으면 버린다 */
  const dropClip = (rel: string): void => setClip((c) => (c && c.rels.some((r) => underPath(r, rel)) ? undefined : c))
  const attempt = async (fn: () => Promise<void>): Promise<void> => {
    try {
      await fn()
    } catch (e) {
      void notify(errText(e))
    }
  }
  /** 새 항목·붙여넣기가 들어갈 폴더: 폴더를 눌렀으면 그 폴더, 파일이면 그 파일이 있는 폴더, 빈 곳이면 프로젝트 루트 */
  const destDir = (target?: FileNode): string => (target ? (target.isDir ? target.rel : parentOf(target.rel)) : '')

  const startNew = (target: FileNode | undefined, isDir: boolean): void => {
    const parent = destDir(target)
    if (parent) expand(parent)
    setEdit({ kind: 'new', parent, isDir })
  }
  const submitNew = (parent: string, isDir: boolean, name: string): Promise<void> => {
    setEdit(undefined)
    return attempt(async () => {
      await window.api.createEntry(parent, name, isDir)
    })
  }
  const submitRename = (node: FileNode, name: string): Promise<void> => {
    setEdit(undefined)
    if (name === node.name) return Promise.resolve()
    return attempt(async () => {
      if (hasDirtyUnder(node.rel)) throw new Error(DIRTY_MSG)
      const to = await window.api.renameEntry(node.rel, name)
      remapExpanded(node.rel, to)
      dropClip(node.rel)
      clearSelection()
      onMoved(node.rel, to)
    })
  }
  const moveTo = (rels: string[], dir: string, cut: boolean): Promise<void> =>
    attempt(async () => {
      const list = topLevel(rels)
      if (cut && list.some((r) => hasDirtyUnder(r))) throw new Error(DIRTY_MSG)
      if (dir) expand(dir)
      for (const rel of list) {
        const to = await window.api.pasteEntry(rel, dir, cut)
        if (cut && to !== rel) {
          remapExpanded(rel, to)
          onMoved(rel, to)
        }
      }
      clearSelection()
    })
  const paste = (target?: FileNode): Promise<void> => {
    if (!clip) return Promise.resolve()
    const { rels, cut } = clip
    if (cut) setClip(undefined)
    return moveTo(rels, destDir(target), cut)
  }
  const remove = (rels: string[]): Promise<void> =>
    attempt(async () => {
      for (const rel of topLevel(rels)) {
        try {
          await window.api.deleteEntry(rel)
        } catch (e) {
          const again = await ask(`'${rel}'을(를) 휴지통으로 보낼 수 없습니다.\n${errText(e)}\n영구 삭제하면 되돌릴 수 없습니다. 영구 삭제할까요?`, { title: '영구 삭제', confirmLabel: '영구 삭제', danger: true })
          if (!again) continue
          await window.api.deleteEntry(rel, true)
        }
        dropClip(rel)
        onRemoved(rel)
      }
      clearSelection()
    })

  return { edit, setEdit, clip, setClip, startNew, submitNew, submitRename, moveTo, paste, remove }
}
