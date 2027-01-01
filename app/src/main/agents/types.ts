import type { ChildProcess } from 'node:child_process'
import type { ShellKind } from '../../core/shellWords'
import type { AgentEvent } from '../../core/agentEvent'
import type { Account, AgentPatch, Attachment, Provider } from '../../shared/types'
import type { AccountService } from '../accountService'
import type { ApprovalQueue } from '../approvals'
import type { BridgeTools } from '../bridge'
import type { QuestionQueue } from '../questions'
import type { AgentRecord } from '../store'
import type { SubagentTracker } from '../subagentTracker'
import type { AwaitingTracker, ToolTracker } from '../toolHooks'
import type { AgentState } from './state'

export interface Located {
  project: string
  agent: AgentRecord
}

/** 에이전트에 보낼 한 번의 사용자 입력 */
export interface Outgoing {
  text: string
  attachments: Attachment[]
  /** 다른 에이전트가 보낸 메시지면 보낸 쪽 */
  from?: { id: string; name: string }
}

/** 세 제공자(Claude Query, CodexQuery, AntigravityQuery)의 세션이 함께 가진 부분. 출력 스트림을 읽고 중단·종료한다 */
export interface SessionQuery extends AsyncIterable<unknown> {
  interrupt(): Promise<unknown>
  close(): void
  getContextUsage(opts?: { detail: 'summary' }): Promise<{ percentage?: number; maxTokens?: number }>
}

/** 어댑터가 연 연결(Claude: claude 프로세스의 스트리밍 입력 query, Codex: codex app-server 연결, Antigravity: agy acp 연결) */
export interface Connection {
  q: SessionQuery
  /** pid가 있으면(Codex·Antigravity) 닫을 때 곧바로, child면(Claude) 잠시 기다린 뒤 프로세스 트리를 정리한다 */
  proc: { child?: ChildProcess; pid?: number }
  /** 입력 스트림(Claude만). 닫을 때 끝낸다 */
  input?: { end(): void }
}

/** 에이전트 1개당 상시 실행되는 프로세스 */
export interface Session extends Connection {
  account: Account
  /** 한 턴(사용자 메시지 1개 → result)이 진행 중 */
  busy: boolean
  /** 중단(interrupt)을 요청했고 결과를 기다리는 중 */
  interrupted: boolean
  /** 우리가 닫는 중(정상 종료/재시작) */
  closing: boolean
}

/** AgentManager가 어댑터에 빌려주는 것 */
export interface AgentHost {
  state: AgentState
  files: ToolTracker
  subs: SubagentTracker
  approvals: Pick<ApprovalQueue, 'request'>
  questions: Pick<QuestionQueue, 'request'>
  /** 앱 MCP 도구의 동작(Claude의 인프로세스 서버가 쓴다) */
  tools: BridgeTools
  /** (Claude) run_subagent를 호출한 서브(메인이 직접이면 없음)와 호출 시점의 권한 모드(도구가 실행되기 전에 알린다) */
  noteRunCall(toolUseId: string, subId?: string, mode?: string): void
  /** 에이전트 간 메시지 도구(MCP)의 이 에이전트용 주소 */
  mcpUrl(agentId: string): Promise<string>
  sessionOf(agentId: string): Session | undefined
  /** 그 에이전트의 세션에 적용된 권한 모드를 새로 알았거나 바뀌었다 */
  permissionChanged(agentId: string): void
  /** 설정 변경(슬래시 명령 /model이 쓴다) */
  update(agentId: string, patch: AgentPatch): void
  snapshot(): void
}

/**
 * 제공자 하나의 차이를 모은 것. 세션 열기, 턴 보내기, 모델·강도·권한 설정, 슬래시 명령, 한도 판정이 AI마다 다르다.
 * AgentManager와 agents/의 공통 코드는 제공자를 가리지 않고 이 인터페이스만 쓴다.
 */
export interface ProviderAdapter {
  readonly provider: Provider
  /** init 이벤트가 첫 메시지를 보낸 뒤에야 온다(Claude). 없으면 세션을 열 때 온다 */
  readonly initOnFirstTurn?: boolean
  /** 셸 도구(Bash)의 명령을 실행하는 셸 */
  readonly shell: ShellKind
  /** 이 제공자의 계정 서비스. 없으면 이 제공자의 에이전트는 시작하지 않는다 */
  readonly accounts: AccountService | undefined

  // ---------- 세션 ----------

  /** 계정 폴더에 대화 기록을 준비하고 연결을 연다(아직 등록 전) */
  open(loc: Located, account: Account, awaiting: AwaitingTracker): Connection
  /** 세션이 등록된 뒤 한 번 불린다. 출력을 읽어도 될 때 pump를 부른다. 시작에 실패하면 fail을 부른다 */
  begin(loc: Located, s: Session, pump: () => void, fail: (text: string, skipRepeat?: boolean) => void): void
  startTurn(s: Session, out: Outgoing): void
  /** 스트림에서 읽은 것 하나를 공통 이벤트로 */
  events(raw: unknown): AgentEvent[]

  // ---------- 설정(모델·추론 강도·권한) ----------

  /** 화면에 선택된 것으로 보일 모델·추론 강도(고른 적이 없으면 기본값) */
  selection(agent: AgentRecord): { model: string; effort: string }
  /** 모델·강도 변경이 가능한 값인지 확인하고(아니면 던진다) 저장할 값으로 정리한다 */
  checkPatch(agent: AgentRecord, patch: AgentPatch): AgentPatch
  /** 저장된 설정을 실행 중인 세션에 알린다. patch에 있는 것만 */
  applySettings(loc: Located, s: Session, patch: AgentPatch): void
  /** 세션에 실제로 적용되었다고 확인한 권한 모드. 아직 모르면 undefined(설정값과 다를 수 있다) */
  appliedPermission(s: Session): string | undefined
  /**
   * 실행 중인 세션의 권한을 좁힌다(도구로 부른 서브). 지금 턴부터 그 모드 이하로 도는 것을 보장할 수 없으면 false
   */
  narrowPermission(loc: Located, s: Session, mode: string): Promise<boolean>
  /** 실행에서 확인된 모델·강도를 기록한다 */
  modelReported(agent: AgentRecord, model: string | undefined, effort: string | undefined): void

  // ---------- 제공자마다 있거나 없는 것 ----------

  /** 앱이 직접 처리하는 슬래시 명령. 처리했으면 true */
  handleCommand?(loc: Located, prompt: string, busy: boolean): boolean
  /** 도구 호출의 시작·끝을 파일 추적기에 알린다(Claude는 훅이 대신한다) */
  toolStarted?(loc: Located, ev: Extract<AgentEvent, { kind: 'tool' }>): void
  toolEnded?(id: string, ok: boolean): void
  /** 턴이 끝날 때마다 부른다. 실패한 턴이 사실은 한도 도달이면 초기화 시각(ms)을 돌려준다 */
  afterTurn?(accountId: string, failed: boolean): Promise<number | undefined>
  /** 이벤트에 초기화 시각이 없는 한도 도달의 초기화 시각(ms)을 조회한다 */
  limitResetsAt?(accountId: string): Promise<number | undefined>
}
