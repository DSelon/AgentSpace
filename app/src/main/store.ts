import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { isAgentActor, sameAgent } from '../core/actor'
import { migrateUsage } from '../core/limits'
import { normalizeMarks } from './marks'
import { DEFAULT_SETTINGS, type Account, type ActivityEntry, type AgentStatus, type ChatItem, type Provider, type Settings, type TabState } from '../shared/types'

export interface AgentRecord {
  id: string
  name: string
  /** 실행 제공자. 없으면(예전 저장 파일) claude */
  provider?: Provider
  /** Claude: 세션 id, Codex: thread id, Antigravity: ACP 세션 id */
  sessionId?: string
  /** 이 에이전트가 마지막으로 실행에 쓴 계정(transcript 복사 원본 판단용) */
  lastAccountId?: string
  /** 마지막 실행에서 확인한 모델/추론 강도 */
  model?: string
  effort?: string
  avatarFg?: string
  avatarBg?: string
  /** 마지막으로 안 컨텍스트 사용률(%)과 윈도우 크기(실행 중 근사용). /clear 하면 지운다 */
  contextPercent?: number
  contextMax?: number
  /** 사용자가 고른 모델 별칭/추론 강도(다음 실행부터 적용) */
  modelSetting?: string
  effortSetting?: string
  /** 사용자가 고른 권한 모드(제공자별 권한 모드 id) */
  permissionSetting?: string
  items: ChatItem[]
}

export interface MarkRecord {
  lastBy?: string
  /** lastBy 에이전트의 id(예전 기록에는 없음) */
  lastById?: string
  /** lastBy 에이전트의 서브에이전트가 한 수정이면 그 이름(예전 기록에는 없음) */
  lastSub?: string
  lastAt?: number
  /** 이 파일을 마지막 작업 위치로 가진 작업 주체들(읽기 포함, 주체당 프로젝트 내 1곳) */
  lastWorks?: { agentName: string; agentId?: string; sub?: string; at: number }[]
  /** 예전 저장 형식(로드/조회 시 lastWorks로 이관) */
  lastWork?: { agentName: string; agentId?: string; at: number }
}

interface PersistedState {
  settings: Settings
  accounts: Account[]
  activeAccountId?: string
  /** Codex 계정(Claude 계정과 따로 저장). 예전 저장 파일에는 없음 */
  codexAccounts?: Account[]
  activeCodexAccountId?: string
  /** Antigravity 계정(예전 저장 파일에는 없음) */
  antigravityAccounts?: Account[]
  activeAntigravityAccountId?: string
  projects: string[]
  currentProject?: string
  agents: Record<string, AgentRecord[]>
  logs: Record<string, ActivityEntry[]>
  marks: Record<string, Record<string, MarkRecord>>
  /** 프로젝트별 열린 탭(예전 저장 파일에는 없음) */
  tabs?: Record<string, TabState>
}

/** 대화 한 줄의 종류별 추가 정보 */
export type ItemExtra = Pick<ChatItem, 'tool' | 'files' | 'images' | 'from' | 'input' | 'fromProvider' | 'fullImages'>

const MAX_LOGS = 500
const MAX_ITEMS = 1000

/** id 없이 저장된 예전 기록에, 그 이름의 에이전트가 프로젝트에 정확히 하나일 때만 id를 채운다(둘 이상이면 누구인지 알 수 없다) */
function fillAgentIds(data: PersistedState): void {
  const idOf = (project: string, name: string, provider?: Provider): string | undefined => {
    const named = (data.agents[project] ?? []).filter((a) => a.name === name)
    return isAgentActor(name) && named.length === 1 && (!provider || named[0].provider === provider) ? named[0].id : undefined
  }
  for (const [project, records] of Object.entries(data.marks)) {
    for (const r of Object.values(records)) {
      for (const w of [...(r.lastWorks ?? []), ...(r.lastWork ? [r.lastWork] : [])]) {
        const id = w.agentId ?? idOf(project, w.agentName)
        if (id) w.agentId = id
      }
      const id = r.lastById ?? (r.lastBy === undefined ? undefined : idOf(project, r.lastBy))
      if (id) r.lastById = id
    }
  }
  for (const [project, logs] of Object.entries(data.logs)) {
    for (const l of logs) {
      const id = l.agentId ?? idOf(project, l.agentName, l.provider)
      if (id) l.agentId = id
    }
  }
}

/** 앱 데이터(userData)의 JSON 파일 하나로 상태를 저장한다. 프로젝트 폴더에는 아무것도 쓰지 않는다. */
export class Store {
  data: PersistedState
  /** 실행 중에만 의미 있는 에이전트 상태(저장하지 않음) */
  runtime = new Map<string, { status: AgentStatus; awaiting?: boolean }>()
  private timer: NodeJS.Timeout | undefined

  constructor(private file: string) {
    this.data = this.load()
  }

  private load(): PersistedState {
    const empty: PersistedState = { settings: { ...DEFAULT_SETTINGS }, accounts: [], projects: [], agents: {}, logs: {}, marks: {} }
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, 'utf-8')) as Partial<PersistedState>
      const data: PersistedState = {
        ...empty,
        ...parsed,
        settings: { ...DEFAULT_SETTINGS, ...(parsed.settings ?? {}) },
        accounts: (parsed.accounts ?? []).map((a) => ({ ...a, usage: migrateUsage(a.usage) })),
        codexAccounts: (parsed.codexAccounts ?? []).map((a) => ({ ...a, usage: migrateUsage(a.usage) })),
        antigravityAccounts: (parsed.antigravityAccounts ?? []).map((a) => ({ ...a, usage: migrateUsage(a.usage) }))
      }
      // 제공자별이던 예전 설정: 공통 값(예전 Claude 값)은 유지하고 codex* 키는 남기지 않는다
      for (const k of ['codexAutoSwitch', 'codexAutoResume', 'codexResumeMessage']) delete (data.settings as unknown as Record<string, unknown>)[k]
      // 제공자가 없던 예전 에이전트는 Claude
      for (const list of Object.values(data.agents)) for (const a of list) a.provider ??= 'claude'
      fillAgentIds(data)
      for (const records of Object.values(data.marks)) normalizeMarks(records)
      return data
    } catch {
      return empty
    }
  }

  /** 짧은 간격의 연속 변경을 모아 한 번에 저장(임시 파일 후 교체) */
  save(): void {
    if (this.timer) return
    this.timer = setTimeout(() => {
      this.timer = undefined
      this.flush()
    }, 300)
  }

  flush(): void {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true })
      const tmp = this.file + '.tmp'
      fs.writeFileSync(tmp, JSON.stringify(this.data), 'utf-8')
      fs.renameSync(tmp, this.file)
    } catch (e) {
      console.error('상태 저장 실패', e)
    }
  }

  agentsOf(project: string): AgentRecord[] {
    return (this.data.agents[project] ??= [])
  }

  findAgent(agentId: string): { project: string; agent: AgentRecord } | undefined {
    for (const [project, list] of Object.entries(this.data.agents)) {
      const agent = list.find((a) => a.id === agentId)
      if (agent) return { project, agent }
    }
    return undefined
  }

  addItem(agent: AgentRecord, kind: ChatItem['kind'], text: string, { tool, files, images, from, input, fromProvider, fullImages }: ItemExtra = {}): ChatItem {
    const item: ChatItem = { id: randomUUID(), ts: Date.now(), kind, text, tool, files, images, ...(fullImages ? { fullImages } : {}), from, input, ...(fromProvider ? { fromProvider } : {}) }
    agent.items.push(item)
    if (agent.items.length > MAX_ITEMS) agent.items.splice(0, agent.items.length - MAX_ITEMS)
    this.save()
    return item
  }

  addLog(project: string, entry: Omit<ActivityEntry, 'id' | 'ts'>): void {
    const list = (this.data.logs[project] ??= [])
    // 기록에 제공자를 남겨 두면 에이전트가 지워진 뒤에도 아이콘을 보일 수 있다
    const provider = entry.provider ?? this.agentsOf(project).find((a) => sameAgent({ agentName: a.name, agentId: a.id }, entry))?.provider
    list.push({ id: randomUUID(), ts: Date.now(), ...entry, ...(provider ? { provider } : {}) })
    if (list.length > MAX_LOGS) list.splice(0, list.length - MAX_LOGS)
    this.save()
  }
}
