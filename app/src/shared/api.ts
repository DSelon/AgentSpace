// 렌더러가 main에 부르는 메서드(IPC). 구현은 main/ipc.ts, 노출은 preload/index.ts.
import type { AgentPatch, ApprovalDecision, Attachment, ChatItem, CommandInfo, FileNode, FileReadResult, Provider, PushEvent, QuestionAnswer, Settings, Snapshot, TabState } from './types'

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
  /** 파일의 디스크 용량(바이트). 프로젝트 밖·파일이 아님·조회 실패면 undefined */
  fileSize(rel: string): Promise<number | undefined>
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
  /** 파일 창 미디어(사진·동영상·오디오) 서버 주소의 앞부분 */
  mediaBase(): Promise<string>
  /** 마크다운 미리보기용: mdRel 파일 기준 상대 경로의 프로젝트 내 이미지를 data URL로. 허용되지 않거나 없으면 undefined */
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
  'fileSize',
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
