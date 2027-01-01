import { sameActor, sameAgent } from '../core/actor'
import type { Actor, ActivityEntry, ActivityKind } from '../shared/types'
import type { IconName } from './components/Icons'

/** 활동 로그 이벤트 유형(요구사항 문서의 기록 대상 순서, 폴더 생성·제거는 뒤에 붙인다) */
export const LOG_KINDS: { kind: ActivityKind; label: string; icon: IconName }[] = [
  { kind: 'limit_reached', label: '한도 도달', icon: 'alert' },
  { kind: 'limit_reset', label: '한도 초기화', icon: 'refresh' },
  { kind: 'account_switch', label: '계정 전환', icon: 'swap' },
  { kind: 'file_created', label: '파일 생성', icon: 'filePlus' },
  { kind: 'file_modified', label: '파일 수정', icon: 'pencil' },
  { kind: 'file_removed', label: '파일 제거', icon: 'trash' },
  { kind: 'folder_created', label: '폴더 생성', icon: 'folderPlus' },
  { kind: 'folder_removed', label: '폴더 제거', icon: 'trash' }
]

/** 로그 목록 한 줄에 보이는 글. 유형은 아이콘이 나타내므로 '계정 전환: ' 같은 머리말은 줄여 좁은 칸에서 잘리지 않게 한다. */
export function logText(entry: Pick<ActivityEntry, 'kind' | 'text'>): string {
  return entry.text.replace(/^(계정 전환|사용량 한도 (도달|초기화)):\s*/, '')
}

/** 로그 필터: 비어 있는 조건은 전체. from/to는 ms epoch(양 끝 포함) */
export interface LogFilter {
  kinds: ActivityKind[]
  agents: Actor[]
  from?: number
  to?: number
}

export const EMPTY_LOG_FILTER: LogFilter = { kinds: [], agents: [] }

/** 필터에서 고른 주체의 이름을 지금 이름으로(고른 뒤 이름이 바뀌었을 수 있다. id 없는 옛 로그는 이름으로 찾는다) */
export function withCurrentNames(selected: Actor[], agents: { id: string; name: string }[]): Actor[] {
  return selected.map((s) => ({ ...s, agentName: agents.find((a) => a.id === s.agentId)?.name ?? s.agentName }))
}

export function filterLogs(logs: ActivityEntry[], f: LogFilter): ActivityEntry[] {
  return logs.filter(
    (l) =>
      (f.kinds.length === 0 || f.kinds.includes(l.kind)) &&
      (f.agents.length === 0 || f.agents.some((a) => sameActor(a, l))) &&
      (f.from === undefined || l.ts >= f.from) &&
      (f.to === undefined || l.ts <= f.to)
  )
}

/** 에이전트 필터에 둘 선택지: 에이전트마다 그 아래에, 로그에 기록된 그 서브에이전트들(이미 끝났거나 지워진 서브도 기록 기준) */
export function logActorOptions(agents: { id: string; name: string }[], logs: Pick<ActivityEntry, 'agentName' | 'agentId' | 'sub'>[]): Actor[] {
  return agents.flatMap((a) => {
    const self: Actor = { agentName: a.name, agentId: a.id }
    const subs = [...new Set(logs.filter((l) => l.sub !== undefined && sameAgent(self, l)).map((l) => l.sub!))]
    return [self, ...subs.map((sub) => ({ ...self, sub }))]
  })
}

/** 적용 중인 필터 조건 개수(시각은 시작·종료 중 하나라도 있으면 1) */
export function activeFilterCount(f: LogFilter): number {
  return (f.kinds.length > 0 ? 1 : 0) + (f.agents.length > 0 ? 1 : 0) + (f.from !== undefined || f.to !== undefined ? 1 : 0)
}
