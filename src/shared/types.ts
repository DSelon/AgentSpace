// main / preload / renderer가 함께 쓰는 타입. 런타임 코드는 두지 않는다(상수 제외).

export interface Settings {
  /** 한도 도달 시 등록 순서대로 다른 계정으로 자동 전환 */
  autoSwitch: boolean
  /** 한도 초기화 시 작업 자동 재개 */
  autoResume: boolean
  /** 계정 전환/자동 재개 때 에이전트에 보내는 메시지 */
  resumeMessage: string
}

export const DEFAULT_SETTINGS: Settings = {
  autoSwitch: true,
  autoResume: true,
  resumeMessage: '사용량 한도 때문에 작업이 중단되었습니다. 이어서 계속 진행해 주세요.'
}

/** 표시하는 사용량 구간: 5시간 세션, 주간 */
export type UsageWindowKey = 'five_hour' | 'seven_day'

/** Agent SDK의 rate_limit_event에서 얻은 한 구간의 마지막 사용량 정보. 단위는 정규화된 값. */
export interface UsageWindow {
  status: 'allowed' | 'allowed_warning' | 'rejected'
  /** 초기화 시각(ms epoch) */
  resetsAt?: number
  /** 사용률(%, 0~100). 이벤트에 있을 때만 존재 */
  utilizationPercent?: number
  /** 마지막으로 이벤트를 받은 시각 */
  updatedAt: number
}

/** 구간별 마지막 사용량. 이벤트가 오지 않은 구간은 없다. */
export type UsageInfo = Partial<Record<UsageWindowKey, UsageWindow>>

export interface Account {
  id: string
  name: string
  /** CLAUDE_CONFIG_DIR로 쓰는 계정 전용 폴더(앱 데이터 아래) */
  configDir: string
  email?: string
  loggedIn?: boolean
  /** 한도 도달 상태이면 초기화 예정 시각(ms epoch) */
  limitedUntil?: number
  usage?: UsageInfo
}

export type AgentStatus = 'idle' | 'running' | 'waiting_limit' | 'limited' | 'error'

export interface ChatItem {
  id: string
  ts: number
  kind: 'user' | 'assistant' | 'tool' | 'system'
  text: string
  tool?: string
}

export interface AgentMeta {
  id: string
  name: string
  status: AgentStatus
  /** 대기 중일 때 재개 예정 시각 */
  waitUntil?: number
}

export type ActivityKind =
  | 'limit_reached'
  | 'limit_reset'
  | 'account_switch'
  | 'file_created'
  | 'file_modified'
  | 'file_removed'

export interface ActivityEntry {
  id: string
  ts: number
  kind: ActivityKind
  text: string
  agentName: string
}

export interface FileNode {
  name: string
  /** 프로젝트 루트 기준 상대 경로('/' 구분) */
  rel: string
  isDir: boolean
  children?: FileNode[]
}

export interface FileMark {
  /** 지금 이 파일을 작업 중인 에이전트 이름 */
  workers: string[]
  lastBy?: string
  lastAt?: number
}

export interface Snapshot {
  settings: Settings
  accounts: Account[]
  activeAccountId?: string
  projects: string[]
  currentProject?: string
  agents: AgentMeta[]
  logs: ActivityEntry[]
  marks: Record<string, FileMark>
}

export type PushEvent =
  | { type: 'snapshot'; snapshot: Snapshot }
  | { type: 'item'; agentId: string; item: ChatItem }
  | { type: 'delta'; agentId: string; text: string }
  | { type: 'files' }

export type FileReadResult =
  | { ok: true; content: string }
  | { ok: false; reason: 'too_large' | 'binary' | 'error'; message: string }

export interface InvokeApi {
  getState(): Promise<Snapshot>
  addProject(): Promise<void>
  selectProject(path: string): Promise<void>
  removeProject(path: string): Promise<void>
  setSettings(patch: Partial<Settings>): Promise<void>
  addAccount(name: string): Promise<void>
  loginAccount(id: string): Promise<string | undefined>
  refreshAccount(id: string): Promise<void>
  switchAccount(id: string): Promise<void>
  removeAccount(id: string): Promise<void>
  createAgent(name: string): Promise<string>
  renameAgent(id: string, name: string): Promise<void>
  deleteAgent(id: string): Promise<void>
  sendMessage(id: string, text: string): Promise<void>
  stopAgent(id: string): Promise<void>
  agentItems(id: string): Promise<ChatItem[]>
  fileTree(): Promise<FileNode[]>
  readFile(rel: string): Promise<FileReadResult>
  writeFile(rel: string, content: string): Promise<void>
}

export type Api = InvokeApi & {
  onEvent(cb: (e: PushEvent) => void): () => void
}

/** preload가 invoke 채널로 노출할 메서드 목록. InvokeApi와 어긋나면 아래 타입 검사에서 컴파일 오류. */
export const API_METHODS = [
  'getState',
  'addProject',
  'selectProject',
  'removeProject',
  'setSettings',
  'addAccount',
  'loginAccount',
  'refreshAccount',
  'switchAccount',
  'removeAccount',
  'createAgent',
  'renameAgent',
  'deleteAgent',
  'sendMessage',
  'stopAgent',
  'agentItems',
  'fileTree',
  'readFile',
  'writeFile'
] as const

type MissingMethods = Exclude<keyof InvokeApi, (typeof API_METHODS)[number]>
type ExtraMethods = Exclude<(typeof API_METHODS)[number], keyof InvokeApi>
export const _apiMethodsMatch: [MissingMethods, ExtraMethods] extends [never, never] ? true : never = true

export const EVENT_CHANNEL = 'agentspace:event'
