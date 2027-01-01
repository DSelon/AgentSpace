import { useCallback, useEffect, useRef, useState } from 'react'
import { movedPath, underPath } from './paths'
import type { AgentMeta, Snapshot } from '../shared/types'
import { useDialogs } from './components/Dialogs'
import type { Row } from './components/TabBar'
import { removeOpenFiles } from './removeOpenFiles'
import { subAsAgent } from './subagents'

/** 닫은 탭 다음에 활성화할 탭: 오른쪽 이웃, 없으면 왼쪽 이웃 */
function neighborAfterClose(list: string[], closed: string): string | undefined {
  const i = list.indexOf(closed)
  const rest = list.filter((x) => x !== closed)
  return rest[Math.min(i, rest.length - 1)]
}

/** 열린 탭(에이전트 줄·파일 줄): 프로젝트별 복원·저장, 고르기·닫기, 저장하지 않은 표시, 삭제·이름 변경 반영 */
export function useOpenTabs(snap: Snapshot | null) {
  // 에이전트 줄 / 파일 줄. 아래 창에는 마지막으로 고른 줄(row)의 활성 탭이 표시된다.
  const [openAgents, setOpenAgents] = useState<string[]>([])
  const [activeAgent, setActiveAgent] = useState<string>()
  const [openFiles, setOpenFiles] = useState<string[]>([])
  const [activeFile, setActiveFile] = useState<string>()
  const filesRef = useRef(openFiles)
  filesRef.current = openFiles
  const [row, setRow] = useState<Row>('chat')
  const [dirty, setDirty] = useState<Record<string, boolean>>({})
  const { ask } = useDialogs()

  const project = snap?.currentProject
  // 프로젝트가 바뀌면 열린 탭을 비우고 그 프로젝트에 저장된 탭을 복원한다. 복원이 끝나기 전에는 저장하지 않는다(빈 상태로 덮어쓰기 방지).
  const [tabsReadyFor, setTabsReadyFor] = useState<string>()
  useEffect(() => {
    setTabsReadyFor(undefined)
    setOpenAgents([])
    setActiveAgent(undefined)
    setOpenFiles([])
    setActiveFile(undefined)
    setDirty({})
    setRow('chat')
    if (!project) return
    let cancelled = false
    void window.api.getTabs(project).then((t) => {
      if (cancelled) return
      if (t) {
        setOpenAgents(t.agents)
        setActiveAgent(t.activeAgent)
        setOpenFiles(t.files)
        setActiveFile(t.activeFile)
        setRow(t.row)
      }
      setTabsReadyFor(project)
    })
    return () => {
      cancelled = true
    }
  }, [project])
  useEffect(() => {
    if (!project || tabsReadyFor !== project) return
    void window.api.setTabs(project, { agents: openAgents, activeAgent, files: openFiles, activeFile, row })
  }, [project, tabsReadyFor, openAgents, activeAgent, openFiles, activeFile, row])

  // 서브에이전트도 같은 탭으로 연다(읽기 전용). 이름·상태는 에이전트 행과 같은 모양으로 맞춘 AgentMeta로 바꿔 쓴다.
  const subs: (AgentMeta & { parent: string })[] = snap?.agents.flatMap((a) => a.subagents.map((s) => subAsAgent(s, a))) ?? []
  const subIds = new Set(subs.map((s) => s.id))
  const tabAgents: AgentMeta[] = [...(snap?.agents ?? []), ...subs]
  const parentOf = useRef(new Map<string, string>())
  parentOf.current = new Map(subs.map((s) => [s.id, s.parent]))

  // 삭제된 에이전트(와 사라진 서브에이전트)의 탭 정리. 선택 중이던 서브에이전트가 사라지면 부모를 선택한다.
  const agentIds = tabAgents.map((a) => a.id).join(',')
  const lastParents = useRef(new Map<string, string>())
  useEffect(() => {
    if (!snap) return
    const alive = new Set(tabAgents.map((a) => a.id))
    setOpenAgents((list) => (list.every((id) => alive.has(id)) ? list : list.filter((id) => alive.has(id))))
    setActiveAgent((id) => {
      if (!id || alive.has(id)) return id
      const parent = lastParents.current.get(id)
      return parent && alive.has(parent) ? parent : undefined
    })
    lastParents.current = new Map([...lastParents.current, ...parentOf.current])
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agentIds])

  const onDirtyChange = useCallback((rel: string, isDirty: boolean) => {
    setDirty((d) => {
      if (!!d[rel] === isDirty) return d
      const next = { ...d }
      if (isDirty) next[rel] = true
      else delete next[rel]
      return next
    })
  }, [])

  const pickAgent = (id: string): void => {
    setOpenAgents((l) => (l.includes(id) ? l : [...l, id]))
    setActiveAgent(id)
    setRow('chat')
  }
  const [tabPickSeq, setTabPickSeq] = useState(0) // 파일 탭을 직접 고른 횟수(디렉토리 선택 해제용)
  const pickFileTab = (rel: string): void => {
    pickFile(rel)
    setTabPickSeq((n) => n + 1)
  }
  const pickFile = (rel: string): void => {
    setOpenFiles((l) => (l.includes(rel) ? l : [...l, rel]))
    setActiveFile(rel)
    setRow('file')
  }
  const closeAgent = (id: string): void => {
    if (id === activeAgent) setActiveAgent(neighborAfterClose(openAgents, id))
    setOpenAgents((l) => l.filter((x) => x !== id))
  }
  const closeFile = (rel: string): void => {
    if (dirty[rel]) {
      void ask(`'${rel}'에 저장하지 않은 변경이 있습니다. 버리고 닫을까요?`, { title: '파일 닫기', confirmLabel: '버리고 닫기', danger: true }).then((ok) => ok && removeFile(rel))
    } else removeFile(rel)
  }
  const removeFile = (rel: string): void => {
    if (rel === activeFile) setActiveFile(neighborAfterClose(openFiles, rel))
    setOpenFiles((l) => l.filter((x) => x !== rel))
    setDirty((d) => {
      if (!d[rel]) return d
      const next = { ...d }
      delete next[rel]
      return next
    })
  }

  // 파일 디렉토리에서 이름이 바뀌거나 옮겨지거나 지워진 경로(폴더면 그 아래 전체)를 열린 파일 탭에 반영한다.
  const hasDirtyUnder = (rel: string): boolean => Object.keys(dirty).some((r) => underPath(r, rel))
  const onMoved = (from: string, to: string): void => {
    const map = (r: string): string => movedPath(r, from, to)
    filesRef.current = filesRef.current.map(map)
    setOpenFiles((l) => l.map(map))
    setActiveFile((a) => a && map(a))
  }
  const onRemoved = (rel: string): void => {
    // 연속 호출(다중 삭제)에서도 앞선 결과 위에서 계산하도록 ref의 최신 목록을 쓴다
    const prev = filesRef.current
    const { rest } = removeOpenFiles(prev, undefined, rel)
    filesRef.current = rest
    setActiveFile((a) => (a && underPath(a, rel) ? removeOpenFiles(prev, a, rel).active : a))
    setOpenFiles(rest)
    setDirty((d) => Object.fromEntries(Object.entries(d).filter(([r]) => !underPath(r, rel))))
  }

  // 선택한 줄에 활성 탭이 없으면(모두 닫힘) 다른 줄을 보여준다.
  const shown: Row | undefined =
    row === 'chat' ? (activeAgent ? 'chat' : activeFile ? 'file' : undefined) : activeFile ? 'file' : activeAgent ? 'chat' : undefined

  return {
    tabAgents,
    subIds,
    openAgents,
    activeAgent,
    openFiles,
    activeFile,
    shown,
    dirty,
    tabPickSeq,
    pickAgent,
    pickFile,
    pickFileTab,
    closeAgent,
    closeFile,
    reorderAgents: setOpenAgents,
    reorderFiles: setOpenFiles,
    onDirtyChange,
    hasDirtyUnder,
    onMoved,
    onRemoved
  }
}
