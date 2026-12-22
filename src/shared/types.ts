// main / preload / renderer가 함께 쓰는 타입. 런타임 코드는 두지 않는다(상수 제외).

/** 에이전트를 실행하는 제공자. 계정 목록·활성 계정·한도 상태가 제공자별로 따로 있다(자동 전환/재개 설정은 공통) */
export type Provider = 'claude' | 'codex' | 'antigravity'

export const PROVIDERS: readonly Provider[] = ['claude', 'codex', 'antigravity']

export const PROVIDER_LABEL: Record<Provider, string> = { claude: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity' }

export interface Settings {
  /** 한도 도달 시 등록 순서대로 같은 제공자의 다른 계정으로 자동 전환(모든 제공자 공통) */
  autoSwitch: boolean
  /** 한도 초기화 시 작업 자동 재개(모든 제공자 공통) */
  autoResume: boolean
  /** 계정 전환/자동 재개 때 에이전트에 보내는 메시지(모든 제공자 공통) */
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

/**
 * 사용량 구간 키. 요금제마다 구간 종류·개수가 달라 고정하지 않는다.
 * Claude: SDK의 rate_limits 키·rateLimitType(five_hour, seven_day, seven_day_opus, overage 등), Codex: 5시간·주간은 five_hour·seven_day, 그 밖은 버킷|길이, Antigravity: agy usage의 버킷 id
 */
export type UsageWindowKey = string

/** Agent SDK의 rate_limit_event에서 얻은 한 구간의 마지막 사용량 정보. 단위는 정규화된 값. */
export interface UsageWindow {
  status: 'allowed' | 'allowed_warning' | 'rejected'
  /** 초기화 시각(ms epoch) */
  resetsAt?: number
  /** 사용률(%, 0~100). 이벤트에 있을 때만 존재 */
  utilizationPercent?: number
  /** 마지막으로 이벤트를 받은 시각 */
  updatedAt: number
  /** 한국어 표시 이름. 없으면 키로 정한다(알려진 Claude 구간) */
  label?: string
  /** 구간 길이(분). 표시 순서를 정하는 데 쓴다 */
  mins?: number
  /** (Codex) 이 구간이 속한 한도 버킷 id. 기본 버킷(codex)만 계정 한도 판정에 쓴다 */
  group?: string
}

/** 구간별 마지막 사용량. 받은 적 없는 구간은 없다. */
export type UsageInfo = Record<UsageWindowKey, UsageWindow>

export interface Account {
  id: string
  name: string
  /** CLAUDE_CONFIG_DIR(Codex는 CODEX_HOME, Antigravity는 홈 폴더)로 쓰는 계정 전용 폴더(앱 데이터 아래) */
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
  kind: 'user' | 'assistant' | 'tool' | 'system' | 'peer'
  text: string
  /** peer(다른 에이전트가 SendMessage 또는 앱의 send_to_agent로 보낸 메시지)일 때 보낸 에이전트 이름 */
  from?: string
  /** peer가 앱 중계(send_to_agent)로 온 것이면 보낸 에이전트의 제공자(아이콘 표시용) */
  fromProvider?: Provider
  tool?: string
  /** tool일 때 도구 입력(긴 문자열은 잘림). 클릭 펼침·diff 표시용 */
  input?: unknown
  /** 사용자 메시지에 첨부한 파일 이름 */
  files?: string[]
  /** 사용자 메시지에 첨부한 이미지의 축소본(data URL). 말풍선에 보여 주는 용도 */
  images?: string[]
  /** images와 같은 순서의 확대 보기용 큰 사본(data URL, 긴 변 1600px 이하). 없는 칸은 ''. 예전 대화에는 없다 */
  fullImages?: string[]
}

/** 메시지에 붙이는 첨부. 이미지는 data(base64)로 직접 전달하고, 그 밖의 파일은 path를 에이전트가 읽는다. */
export interface Attachment {
  name: string
  mime?: string
  /** 디스크 파일이면 절대 경로 */
  path?: string
  /** 이미지 내용(base64, data URL 접두사 없음) */
  data?: string
  /** 말풍선 표시용 축소본(data URL). 에이전트에는 보내지 않는다. */
  thumb?: string
  /** 확대 보기용 큰 사본(data URL). 저장·표시용이며 에이전트에는 보내지 않는다 */
  full?: string
}

/** 슬래시 명령 미리보기 한 줄(Agent SDK supportedCommands) */
export interface CommandInfo {
  name: string
  description: string
  argumentHint: string
}

/** 에이전트 실행 중 SDK가 띄운 서브에이전트(런타임 정보, 저장하지 않음) */
export interface SubagentMeta {
  id: string
  description: string
  /** subagent_type(Explore 등) */
  type?: string
  status: 'running' | 'completed' | 'failed' | 'stopped'
  /** 이 서브에이전트를 띄운 서브에이전트(task_id). 메인이 띄웠으면 없음 */
  parentId?: string
  /** 이 서브에이전트가 쓰는 모델(자기 assistant 메시지의 message.model). 아직 응답 전이면 없음 */
  model?: string
  /** 이 서브에이전트의 추론 강도(그 안에서 호출한 도구의 훅 입력 effort.level). 도구를 쓰기 전이면 없음 */
  effort?: string
}

export interface AgentMeta {
  id: string
  name: string
  /** 이 에이전트를 실행하는 제공자. 서브에이전트는 부모의 제공자를 따른다 */
  provider: Provider
  /** 이번 실행의 서브에이전트. 실행 중이 아니면 마지막 실행의 결과가 남아 있다 */
  subagents: SubagentMeta[]
  status: AgentStatus
  /** 실행 중(running) 권한 승인·사용자 질문 응답을 기다리는 중. 표시만 '대기 중'으로 바뀌고 status는 running 그대로 */
  awaiting?: boolean
  /** 실행에서 확인한 모델 이름(SDK init 메시지). 아직 실행 전이면 없음 */
  model?: string
  /** 실행에서 확인한 추론 강도(훅 입력의 effort.level). 모델이 지원하지 않거나 아직 도구를 쓰지 않았으면 없음 */
  effort?: string
  /** 이니셜 배지 글자색·배경색(AVATAR_COLORS 중 하나). 없으면 기본색 */
  avatarFg?: string
  avatarBg?: string
  /** 컨텍스트 사용률(0~100). SDK getContextUsage의 percentage를 실행 뒤 저장하고, 실행 중에는 usage로 근사. 모르면 없음 */
  contextPercent?: number
  /** 컨텍스트 최대 토큰. 모르면 없음 */
  contextMax?: number
  /** 선택된 모델(Claude: MODEL_CHOICES 별칭, Codex: model/list의 id, Antigravity: agy models의 id). 고른 적이 없으면 제공자 기본값. 다음 실행부터 적용 */
  modelSetting: string
  /** 선택된 추론 강도(Claude: EFFORT_LEVELS, Codex: 모델이 지원하는 값). 고른 적이 없으면 제공자 기본값. 다음 실행부터 적용 */
  effortSetting: string
  /** 선택된 권한 모드(Claude: PERMISSION_MODES, Codex: CODEX_PERMISSION_MODES, Antigravity: ANTIGRAVITY_PERMISSION_MODES의 id). 고른 적이 없으면 기본값. 실행 중이면 즉시(Codex는 다음 턴부터) 적용 */
  permissionSetting: string
  /** 사용자 승인을 기다리는 도구 호출 요청(오래된 순) */
  approvals?: ApprovalRequest[]
  /** 사용자 답을 기다리는 질문(AskUserQuestion) 요청(오래된 순) */
  questions?: QuestionRequest[]
}

/** 도구 사용 승인 요청(canUseTool) */
export interface ApprovalRequest {
  id: string
  tool: string
  /** 명령·경로 등 입력 요약 */
  detail: string
  /** SDK 권한 제안이 있어 '항상 허용'을 줄 수 있음 */
  canAlways: boolean
}

export type ApprovalDecision = 'allow' | 'always' | 'deny'

/** 질문 도구(AskUserQuestion) 요청 */
export interface QuestionRequest {
  id: string
  questions: QuestionItem[]
}

export interface QuestionItem {
  question: string
  header: string
  multiSelect: boolean
  options: { label: string; description: string }[]
}

/** 질문에 대한 사용자 답. null이면 건너뛰기. answers[i]는 questions[i]의 선택 라벨들(기타는 입력문) */
export type QuestionAnswer = string[][] | null

/** 이니셜 배지에서 고를 수 있는 색 프리셋 id. 라이트/다크별 실제 값은 theme.css의 --pc-<id>(글자)·--pb-<id>(배경) */
export const AVATAR_COLORS = ['gray', 'red', 'orange', 'yellow', 'green', 'teal', 'blue', 'violet', 'pink'] as const

/** Agent SDK ModelInfo(supportedModels)의 별칭 행. 'default'(미지정)는 목록에 두지 않는다 */
export const MODEL_CHOICES = ['opus', 'sonnet', 'fable', 'haiku'] as const

/** Agent SDK EffortLevel */
export const EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'] as const

/**
 * 에이전트에 모델/추론 강도를 고른 적이 없을 때 선택되어 있는 값.
 * Claude Code 기본: 모델은 'default'(구독/API 계정 모두 Opus 5.5), 추론 강도는 모델 기본값(Opus 5.6·Sonnet 5.6·Fable 5.2·Haiku 5.5 모두 medium).
 */
export const DEFAULT_MODEL: (typeof MODEL_CHOICES)[number] = 'opus'
export const DEFAULT_EFFORT: (typeof EFFORT_LEVELS)[number] = 'medium'

/**
 * 권한 모드 선택지(Agent SDK PermissionMode). 권한 무시(bypassPermissions)는 두지 않는다.
 * 승인이 필요한 도구 호출은 대화 창의 승인 요청(canUseTool)으로 묻는다.
 */
export const PERMISSION_MODES = [
  { id: 'auto', label: '자동', desc: 'Claude가 권한 결정을 처리합니다' },
  { id: 'default', label: '수동', desc: '변경하기 전에 항상 확인합니다' },
  { id: 'acceptEdits', label: '편집 자동 수락', desc: '모든 파일 편집을 자동으로 수락합니다' },
  { id: 'plan', label: '계획', desc: '변경하기 전에 계획을 세웁니다' }
] as const
export type PermissionModeId = (typeof PERMISSION_MODES)[number]['id']
export const DEFAULT_PERMISSION: PermissionModeId = 'auto'

/**
 * Codex 권한 모드 선택지. app-server의 승인 정책(approvalPolicy)과 샌드박스(sandbox)를 묶은 것이다.
 * 위험 전체 접근(danger-full-access)·승인 없음(never)은 두지 않는다.
 */
export const CODEX_PERMISSION_MODES = [
  { id: 'auto', label: '자동', desc: '작업 폴더 안에서 편집·실행합니다', approval: 'on-request', sandbox: 'workspace-write' },
  { id: 'default', label: '수동', desc: '신뢰하지 않는 명령을 확인합니다', approval: 'untrusted', sandbox: 'workspace-write' },
  { id: 'readOnly', label: '읽기 전용', desc: '읽기만 하고 변경은 확인합니다', approval: 'on-request', sandbox: 'read-only' }
] as const
export const DEFAULT_CODEX_PERMISSION = 'auto'

/**
 * Antigravity 권한 모드 선택지. agy의 실행 모드(--mode accept-edits|auto|plan)와 같은 id를 ACP session/set_mode로 보낸다.
 * 'default'는 모드를 따로 지정하지 않는 기본(도구마다 확인)이다. 승인 무시(--dangerously-skip-permissions)는 두지 않는다.
 */
export const ANTIGRAVITY_PERMISSION_MODES = [
  { id: 'default', label: '수동', desc: '변경하기 전에 항상 확인합니다' },
  { id: 'accept-edits', label: '편집 자동 수락', desc: '파일 편집을 자동으로 수락합니다' },
  { id: 'auto', label: '자동', desc: 'Antigravity가 권한 결정을 처리합니다' },
  { id: 'plan', label: '계획', desc: '변경하기 전에 계획을 세웁니다' }
] as const
export const DEFAULT_ANTIGRAVITY_PERMISSION = 'default'

/** 제공자별 권한 모드 선택지와 기본값 */
export function permissionModesOf(provider: Provider): readonly { id: string; label: string; desc: string }[] {
  return provider === 'codex' ? CODEX_PERMISSION_MODES : provider === 'antigravity' ? ANTIGRAVITY_PERMISSION_MODES : PERMISSION_MODES
}
export function defaultPermissionOf(provider: Provider): string {
  return provider === 'codex' ? DEFAULT_CODEX_PERMISSION : provider === 'antigravity' ? DEFAULT_ANTIGRAVITY_PERMISSION : DEFAULT_PERMISSION
}

/** Claude supportedModels의 한 행(별칭 → 실제 모델 id). 모델 이름에 버전을 붙이는 데 쓴다 */
export interface ClaudeModelInfo {
  value: string
  resolvedModel?: string
  displayName: string
}

/** Codex model/list의 한 모델(숨김 제외) */
export interface CodexModelInfo {
  id: string
  name: string
  /** 이 모델이 지원하는 추론 강도 */
  efforts: string[]
  defaultEffort: string
  isDefault: boolean
}

/** Antigravity `agy models`를 계열 단위로 묶은 한 모델 */
export interface AntigravityModelInfo {
  /** 추론 강도를 뺀 모델 id */
  id: string
  name: string
  /** 낮은 것부터. 강도가 없는 모델은 빈 목록 */
  efforts: string[]
  defaultEffort: string
}

/** 에이전트 설정 변경. null은 기본값으로 되돌림, 생략한 키는 그대로 */
export interface AgentPatch {
  avatarFg?: string | null
  avatarBg?: string | null
  model?: string | null
  effort?: string | null
  permission?: string | null
}

export type ActivityKind =
  | 'limit_reached'
  | 'limit_reset'
  | 'account_switch'
  | 'file_created'
  | 'file_modified'
  | 'file_removed'
  | 'folder_created'
  | 'folder_removed'

export interface ActivityEntry {
  id: string
  ts: number
  kind: ActivityKind
  text: string
  /** 최상위 에이전트 이름(서브에이전트가 한 일도 그 부모 에이전트 이름) */
  agentName: string
  /** 기록 당시 그 에이전트의 제공자(에이전트가 지워져도 아이콘이 남도록). 예전 기록·사용자가 한 일은 없음 */
  provider?: Provider
  /** 서브에이전트가 한 일이면 그 서브에이전트 이름. 예전 기록·에이전트가 직접 한 일은 없음 */
  sub?: string
}

/** 작업 주체: 에이전트, 또는 그 에이전트의 서브에이전트(sub) */
export interface Actor {
  agentName: string
  sub?: string
}

export interface FileNode {
  name: string
  /** 프로젝트 루트 기준 상대 경로('/' 구분) */
  rel: string
  isDir: boolean
  children?: FileNode[]
  /** 폴더이고 아직 내용을 읽지 않음(node_modules·.git처럼 큰 폴더). 펼칠 때 fileChildren으로 읽는다 */
  lazy?: boolean
}

export interface FileMark {
  /** 지금 이 파일을 작업 중인 에이전트(서브에이전트) */
  workers: Actor[]
  lastBy?: string
  /** lastBy가 에이전트이고 그 서브에이전트가 마지막으로 수정했으면 서브에이전트 이름 */
  lastSub?: string
  lastAt?: number
  /** 이 파일을 마지막 작업 위치로 가진 작업 주체들(이 파일에서 진행 중인 주체는 제외) */
  lasts: (Actor & { at: number })[]
}

export interface Snapshot {
  settings: Settings
  /** Claude 계정(목록·활성 계정·한도 상태는 Codex와 완전히 분리) */
  accounts: Account[]
  activeAccountId?: string
  /** 계정 추가(브라우저 로그인) 진행 중 */
  addingAccount: boolean
  codexAccounts: Account[]
  activeCodexAccountId?: string
  addingCodexAccount: boolean
  antigravityAccounts: Account[]
  activeAntigravityAccountId?: string
  addingAntigravityAccount: boolean
  /** Antigravity가 제공하는 모델 목록(아직 못 불러왔으면 빈 목록) */
  antigravityModels: AntigravityModelInfo[]
  /** agy 실행 파일이 PATH에 있는지(없으면 Antigravity는 '설치 필요') */
  agyInstalled: boolean
  /** Codex가 제공하는 모델 목록(아직 못 불러왔으면 빈 목록) */
  codexModels: CodexModelInfo[]
  /** Claude가 알려 준 모델 목록(아직 못 불러왔으면 빈 목록) */
  claudeModels: ClaudeModelInfo[]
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
  /** 이번 응답의 출력 토큰 수(응답 안에서 누적). start: 새 응답이 시작됨 */
  | { type: 'tokens'; agentId: string; tokens: number; start?: boolean }
  | { type: 'cleared'; agentId: string }
  | { type: 'files' }

export type FileReadResult =
  | { ok: true; content: string }
  | { ok: false; reason: 'too_large' | 'binary' | 'error'; message: string }

/** 프로젝트별로 저장하는 열린 탭(서브에이전트 탭은 실행 중에만 있어 저장하지 않는다) */
export interface TabState {
  agents: string[]
  activeAgent?: string
  files: string[]
  activeFile?: string
  row: 'chat' | 'file'
}

export interface InvokeApi {
  getState(): Promise<Snapshot>
  addProject(): Promise<void>
  selectProject(path: string): Promise<void>
  removeProject(path: string): Promise<void>
  setSettings(patch: Partial<Settings>): Promise<void>
  /** 로그인을 시작하고 끝날 때까지 기다린다. 성공하면 undefined, 실패면 사유, 취소면 빈 문자열 */
  addAccount(provider?: Provider): Promise<string | undefined>
  cancelAddAccount(provider?: Provider): Promise<void>
  reorderAccounts(ids: string[], provider?: Provider): Promise<void>
  refreshAccount(id: string): Promise<void>
  switchAccount(id: string): Promise<void>
  removeAccount(id: string): Promise<void>
  createAgent(name: string, provider?: Provider): Promise<string>
  renameAgent(id: string, name: string): Promise<void>
  reorderAgents(ids: string[]): Promise<void>
  /** 프로젝트 목록을 주어진 경로 순서로 바꾼다(목록에 없는 경로는 무시, 빠진 프로젝트는 뒤에 보존) */
  reorderProjects(paths: string[]): Promise<void>
  deleteAgent(id: string): Promise<void>
  updateAgent(id: string, patch: AgentPatch): Promise<void>
  /** 도구 승인 요청에 응답 */
  answerApproval(agentId: string, requestId: string, decision: ApprovalDecision): Promise<void>
  /** 질문 도구 요청에 응답(null=건너뛰기) */
  answerQuestion(agentId: string, requestId: string, answer: QuestionAnswer): Promise<void>
  sendMessage(id: string, text: string, attachments?: Attachment[]): Promise<void>
  /** 슬래시 명령 목록. Codex 에이전트(agentId)는 앱이 처리하는 명령과 그 작업 폴더의 스킬, Antigravity 에이전트는 agy가 알려 준 명령, 그 밖에는 현재 프로젝트의 Claude Code 명령 */
  listCommands(agentId?: string): Promise<CommandInfo[]>
  stopAgent(id: string): Promise<void>
  agentItems(id: string): Promise<ChatItem[]>
  fileTree(): Promise<FileNode[]>
  /** 지연 폴더(lazy)의 한 층. 하위 폴더도 lazy */
  fileChildren(rel: string): Promise<FileNode[]>
  readFile(rel: string): Promise<FileReadResult>
  writeFile(rel: string, content: string): Promise<void>
  /** 저장된 열린 탭. 사라진 에이전트·파일은 뺀다. 없으면 undefined */
  getTabs(project: string): Promise<TabState | undefined>
  setTabs(project: string, tabs: TabState): Promise<void>
  /** 파일 디렉토리 편집(경로는 프로젝트 상대, 프로젝트 밖은 거부). 새로 생긴 경로를 돌려준다 */
  createEntry(parentRel: string, name: string, isDir: boolean): Promise<string>
  renameEntry(rel: string, name: string): Promise<string>
  /** permanent가 아니면 휴지통으로 보낸다(실패하면 예외) */
  deleteEntry(rel: string, permanent?: boolean): Promise<void>
  /** srcRel을 destDirRel 폴더로 이동(move)하거나 복사. 이름이 겹치면 ' 복사' 접미로 피한다 */
  pasteEntry(srcRel: string, destDirRel: string, move: boolean): Promise<string>
  /** 마크다운 미리보기용: mdRel 파일 기준 상대 경로의 프로젝트 내 이미지를 data URL로. 허용되지 않거나 없으면 undefined */
  /** 파일 창 미디어(사진·동영상·오디오) 서버 주소의 앞부분 */
  mediaBase(): Promise<string>
  readImage(mdRel: string, src: string): Promise<string | undefined>
  /** 대화 답변의 마크다운 이미지(절대·상대 경로, file://)를 data URL로(SVG 포함). 현재 프로젝트 폴더 안 파일만, 아니면 undefined */
  readChatImage(src: string): Promise<string | undefined>
  /** 이미지 생성 카드의 savedPath(작업 폴더 밖 가능)를 data URL로. 카드에 기록된 경로가 아니면 undefined */
  readGeneratedImage(file: string): Promise<string | undefined>
  /** 마크다운 미리보기용: 각 경로(mdRel 폴더 → 프로젝트 루트 순으로 해석)가 프로젝트 안의 파일이면 프로젝트 상대 경로, 아니면 undefined */
  resolveFileLinks(mdRel: string, targets: string[]): Promise<(string | undefined)[]>
  /** http/https/mailto 링크를 기본 브라우저로 연다 */
  openExternal(url: string): Promise<void>
}

export type Api = InvokeApi & {
  onEvent(cb: (e: PushEvent) => void): () => void
  /** 끌어놓거나 붙여넣거나 고른 File의 디스크 경로. 디스크 파일이 아니면 빈 문자열 */
  pathForFile(file: File): string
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
  'reorderAgents',
  'reorderProjects',
  'deleteAgent',
  'updateAgent',
  'answerApproval',
  'answerQuestion',
  'sendMessage',
  'listCommands',
  'stopAgent',
  'agentItems',
  'fileTree',
  'fileChildren',
  'readFile',
  'writeFile',
  'getTabs',
  'setTabs',
  'createEntry',
  'renameEntry',
  'deleteEntry',
  'pasteEntry',
  'mediaBase',
  'readImage',
  'readGeneratedImage',
  'readChatImage',
  'resolveFileLinks',
  'openExternal'
] as const

type MissingMethods = Exclude<keyof InvokeApi, (typeof API_METHODS)[number]>
type ExtraMethods = Exclude<(typeof API_METHODS)[number], keyof InvokeApi>
export const _apiMethodsMatch: [MissingMethods, ExtraMethods] extends [never, never] ? true : never = true

export const EVENT_CHANNEL = 'agentspace:event'
