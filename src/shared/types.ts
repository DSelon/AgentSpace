// main / preload / renderer가 함께 쓰는 타입. 런타임 코드는 두지 않는다(상수 제외).

export interface Settings {
  /** 한도 도달 시 등록 순서대로 다른 계정으로 자동 전환 */
  autoSwitch: boolean
  /** 한도 초기화 시 작업 자동 재개 */
  autoResume: boolean
  /** 계정 전환/자동 재개 때 에이전트에 보내는 메시지 */
  resumeMessage: string
  /** 화면 테마. system은 OS 설정을 따른다 */
  theme: ThemeSetting
  /** 가로: 좌·중·우 3열, 세로: 상·중·하, 자동: 창 가로세로 비율로 전환 */
  layout: LayoutSetting
  /** 사용자가 끌어서 정한 영역 크기(px). 없는 값은 기본 크기 */
  panelSizes: PanelSizes
}

/** 가로 모드: left/right 너비, 세로 모드: top/bottom 높이 */
export interface PanelSizes {
  left?: number
  right?: number
  top?: number
  bottom?: number
}

export type ThemeSetting = 'system' | 'light' | 'dark'
export type LayoutSetting = 'horizontal' | 'vertical' | 'auto'

export const DEFAULT_SETTINGS: Settings = {
  autoSwitch: true,
  autoResume: true,
  resumeMessage: '사용량 한도 때문에 작업이 중단되었습니다. 이어서 계속 진행해 주세요.',
  theme: 'system',
  layout: 'horizontal',
  panelSizes: {}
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
  /** 실행에서 확인한 모델 이름(SDK init 메시지). 아직 실행 전이면 없음 */
  model?: string
  /** 실행에서 확인한 추론 강도(훅 입력의 effort.level). 모델이 지원하지 않거나 아직 도구를 쓰지 않았으면 없음 */
  effort?: string
  /** 초상화 프리셋(AVATAR_PRESETS 중 하나). 없으면 기본 아이콘 */
  avatar?: string
  /** 사용자가 고른 모델 별칭(MODEL_CHOICES). 없으면 SDK 기본값. 다음 실행부터 적용 */
  modelSetting?: string
  /** 사용자가 고른 추론 강도(EFFORT_LEVELS). 없으면 모델 기본값. 다음 실행부터 적용 */
  effortSetting?: string
}

/** 에이전트 목록에서 고를 수 있는 초상화(이모지 프리셋) */
export const AVATAR_PRESETS = ['🤖', '🦊', '🐱', '🐶', '🦉', '🐼', '🐙', '🦄', '🚀', '⚡', '🔥', '🌟'] as const

/** Agent SDK ModelInfo(supportedModels)의 별칭 행. 'default'(미지정)는 목록에 두지 않고 '기본'으로 표시 */
export const MODEL_CHOICES = ['opus', 'sonnet', 'fable', 'haiku'] as const

/** Agent SDK EffortLevel */
export const EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'] as const

/** 에이전트 설정 변경. null은 기본값으로 되돌림, 생략한 키는 그대로 */
export interface AgentPatch {
  avatar?: string | null
  model?: string | null
  effort?: string | null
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
  /** 계정 추가(브라우저 로그인) 진행 중 */
  addingAccount: boolean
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
  /** 로그인을 시작하고 끝날 때까지 기다린다. 성공하면 undefined, 실패면 사유, 취소면 빈 문자열 */
  addAccount(): Promise<string | undefined>
  cancelAddAccount(): Promise<void>
  reorderAccounts(ids: string[]): Promise<void>
  refreshAccount(id: string): Promise<void>
  switchAccount(id: string): Promise<void>
  removeAccount(id: string): Promise<void>
  createAgent(name: string): Promise<string>
  renameAgent(id: string, name: string): Promise<void>
  deleteAgent(id: string): Promise<void>
  updateAgent(id: string, patch: AgentPatch): Promise<void>
  sendMessage(id: string, text: string): Promise<void>
  stopAgent(id: string): Promise<void>
  agentItems(id: string): Promise<ChatItem[]>
  fileTree(): Promise<FileNode[]>
  readFile(rel: string): Promise<FileReadResult>
  writeFile(rel: string, content: string): Promise<void>
  /** 마크다운 미리보기용: mdRel 파일 기준 상대 경로의 프로젝트 내 이미지를 data URL로. 허용되지 않거나 없으면 undefined */
  readImage(mdRel: string, src: string): Promise<string | undefined>
  /** http/https/mailto 링크를 기본 브라우저로 연다 */
  openExternal(url: string): Promise<void>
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
  'cancelAddAccount',
  'reorderAccounts',
  'refreshAccount',
  'switchAccount',
  'removeAccount',
  'createAgent',
  'renameAgent',
  'deleteAgent',
  'updateAgent',
  'sendMessage',
  'stopAgent',
  'agentItems',
  'fileTree',
  'readFile',
  'writeFile',
  'readImage',
  'openExternal'
] as const

type MissingMethods = Exclude<keyof InvokeApi, (typeof API_METHODS)[number]>
type ExtraMethods = Exclude<(typeof API_METHODS)[number], keyof InvokeApi>
export const _apiMethodsMatch: [MissingMethods, ExtraMethods] extends [never, never] ? true : never = true

export const EVENT_CHANNEL = 'agentspace:event'
