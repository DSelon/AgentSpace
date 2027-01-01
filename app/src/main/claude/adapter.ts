import { spawn, type ChildProcess } from 'node:child_process'
import { query, type EffortLevel, type Options, type PermissionMode, type Query, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import { buildContent } from '../../core/attachments'
import { InputStream } from '../../core/inputStream'
import type { AgentEvent } from '../../core/agentEvent'
import { normalizeSdkMessage } from '../../core/sdkMessages'
import { DEFAULT_EFFORT, DEFAULT_MODEL, EFFORT_LEVELS, MODEL_CHOICES } from '../../shared/providers'
import type { Account, AgentPatch, ClaudeModelInfo } from '../../shared/types'
import type { AccountService } from '../accountService'
import { assertAllowed, permissionOf } from '../agents/common'
import { prepareTranscript } from '../agents/transcripts'
import type { AgentHost, Connection, Located, Outgoing, ProviderAdapter, Session } from '../agents/types'
import { CLAUDE_BRIDGE_TOOLS, CLAUDE_RUN_TOOL, claudeBridgeServer } from '../bridge'
import { resolveClaudePath } from './claudePath'
import { hasSession, transferSession } from '../sessionTransfer'
import type { AgentRecord } from '../store'
import { buildToolHooks, type AwaitingTracker } from '../toolHooks'

interface ClaudeSession extends Session {
  q: Query
  input: InputStream<SDKUserMessage>
  /** 첨부 때문에 읽기를 허용한 폴더들 */
  dirs?: Set<string>
  /** 프로세스에 적용되었다고 확인한 권한 모드 */
  mode?: string
}

/** Claude Code: Agent SDK의 스트리밍 입력 query로 claude 프로세스 하나를 계속 띄워 둔다 */
export class ClaudeAdapter implements ProviderAdapter {
  readonly provider = 'claude'
  /** 첫 메시지를 보내야 init이 온다 */
  readonly initOnFirstTurn = true
  readonly shell = 'posix' as const
  /** Claude가 알려 준 모델 목록(별칭 → 실제 모델 id) */
  models: ClaudeModelInfo[] = []
  private modelsLoading = false

  constructor(
    private host: AgentHost,
    readonly accounts: AccountService
  ) {}

  open(loc: Located, account: Account, awaiting: AwaitingTracker): Connection {
    const { agent, project } = loc
    const { host } = this
    prepareTranscript(host.state, loc, account, this.accounts, {
      has: (id, dir) => hasSession(project, id, dir),
      transfer: (id, from, to) => transferSession(project, id, from, to)
    })
    agent.lastAccountId = account.id

    const input = new InputStream<SDKUserMessage>()
    const proc: { child?: ChildProcess } = {}
    const options: Options = {
      cwd: project,
      title: agent.sessionId ? undefined : agent.name,
      // 내장 ListAgents에 이 이름으로 보이도록 프로세스에도 이름을 준다(같은 계정 폴더·같은 cwd일 때 서로 보인다)
      // replay-user-messages: 다른 에이전트가 SendMessage로 보낸 메시지(origin.kind === 'peer')도 출력 스트림에 내보내게 한다
      extraArgs: { name: agent.name, 'replay-user-messages': null },
      env: this.accounts.envFor(account),
      resume: agent.sessionId,
      model: this.selection(agent).model,
      effort: this.selection(agent).effort as EffortLevel,
      includePartialMessages: true,
      // 서브에이전트의 대화(텍스트)를 받는다. 이것이 없으면 손자 이상(서브가 띄운 서브)의 메시지는 아예 오지 않아 대화·모델이 비어 있다.
      forwardSubagentText: true,
      permissionMode: permissionOf(agent) as PermissionMode,
      allowedTools: ['Read', 'Glob', 'Grep', ...CLAUDE_BRIDGE_TOOLS],
      // 에이전트 간 메시지·서브에이전트 호출 도구(앱이 처리). 앱 소유 도구라 승인 없이 허용한다
      mcpServers: { agentspace: claudeBridgeServer(agent.id, host.tools) },
      // 승인이 필요한 도구 호출은 대화 창에 승인 요청으로 올린다(수동=모든 변경, 편집 자동 수락=편집 외, 자동=분류기가 못 정한 것).
      // 질문 도구(AskUserQuestion)는 질문 카드로 답을 받는다. ExitPlanMode(계획 승인)는 일반 승인 요청으로 보인다.
      canUseTool: async (tool, input, o) =>
        CLAUDE_BRIDGE_TOOLS.includes(tool)
          ? { behavior: 'allow', updatedInput: input }
          : tool === 'AskUserQuestion'
            ? host.questions.request(agent.id, input, { signal: o.signal, sub: o.agentID })
            : host.approvals.request(agent.id, tool, input, { signal: o.signal, suggestions: o.suggestions }),
      systemPrompt: { type: 'preset', preset: 'claude_code' },
      abortController: new AbortController(),
      pathToClaudeCodeExecutable: resolveClaudePath(),
      // 프로세스를 직접 띄워 PID를 알아 둔다(종료 때 자식까지 확실히 정리하기 위해)
      spawnClaudeCodeProcess: (o) => {
        const child = spawn(o.command, o.args, { cwd: o.cwd, env: o.env as NodeJS.ProcessEnv, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true, signal: o.signal })
        proc.child = child
        return child
      },
      hooks: buildToolHooks(host.files, project, agent, (level) => host.state.setEffort(agent, level), (subId, level) => host.subs.setSubEffort(agent.id, subId, level), awaiting, (name, id, subId, mode) => {
        if (name === CLAUDE_RUN_TOOL) host.noteRunCall(id, subId, mode)
      })
    }
    return { q: query({ prompt: input, options }), input, proc }
  }

  begin(loc: Located, s: Session, pump: () => void): void {
    this.confirmMode(loc, s)
    this.loadModels(s.q as Query)
    pump()
  }

  startTurn(session: Session, out: Outgoing): void {
    const s = session as ClaudeSession
    let content: string | ReturnType<typeof buildContent>['content'] = out.text
    if (out.attachments.length > 0) {
      const built = buildContent(out.text, out.attachments)
      content = built.content
      const dirs = (s.dirs ??= new Set())
      const fresh = built.dirs.filter((d) => !dirs.has(d))
      if (fresh.length > 0) {
        for (const d of fresh) dirs.add(d)
        void s.q.applyFlagSettings({ permissions: { additionalDirectories: [...dirs] } }).catch(() => undefined)
      }
    }
    s.input.push({ type: 'user', message: { role: 'user', content }, parent_tool_use_id: null } as SDKUserMessage)
  }

  events(raw: unknown): AgentEvent[] {
    return normalizeSdkMessage(raw)
  }

  selection(agent: AgentRecord): { model: string; effort: string } {
    return { model: agent.modelSetting ?? DEFAULT_MODEL, effort: agent.effortSetting ?? DEFAULT_EFFORT }
  }

  checkPatch(_agent: AgentRecord, patch: AgentPatch): AgentPatch {
    assertAllowed(patch.model, MODEL_CHOICES, '모델')
    assertAllowed(patch.effort, EFFORT_LEVELS, '추론 강도')
    return patch
  }

  /** 상시 프로세스에 바로 적용한다(진행 중인 턴이 있으면 다음 응답부터) */
  applySettings(loc: Located, s: Session, patch: AgentPatch): void {
    const q = s.q as Query
    const { model, effort } = this.selection(loc.agent)
    // 새 모델이 자동 모드를 지원하지 않을 수 있어 다시 확인한다(이미 수동으로 내린 것은 그대로)
    const recheck = patch.model !== undefined && patch.permission === undefined && (s as ClaudeSession).mode !== 'default'
    if (patch.model !== undefined) void q.setModel(model).catch(() => undefined)
    if (patch.permission !== undefined) {
      // 바꾸기에 성공한 뒤에 적용 모드를 갱신한다(실패하면 이전 모드 그대로다)
      void q.setPermissionMode(permissionOf(loc.agent) as PermissionMode).then(
        () => this.confirmMode(loc, s),
        () => this.host.state.item(loc, 'system', '권한 모드를 바꾸지 못했습니다. 다음 실행부터 적용됩니다.')
      )
    } else if (recheck) this.confirmMode(loc, s)
    if (patch.effort !== undefined) void q.applyFlagSettings({ effortLevel: effort as EffortLevel }).catch(() => undefined)
  }

  /** 추론 강도는 훅 입력으로 따로 확인한다(open의 buildToolHooks) */
  modelReported(agent: AgentRecord, model: string | undefined): void {
    this.host.state.setModel(agent, model)
  }

  /** 세션에서 모델 목록을 한 번 받아 둔다. 실패하면 다음 세션에서 다시 시도한다 */
  private loadModels(q: Query): void {
    if (this.models.length > 0 || this.modelsLoading || typeof q.supportedModels !== 'function') return
    this.modelsLoading = true
    void q
      .supportedModels()
      .then((models) => {
        this.models = models.map((m) => ({ value: m.value, resolvedModel: m.resolvedModel, displayName: m.displayName, ...(m.supportedEffortLevels ? { efforts: [...m.supportedEffortLevels] } : {}) }))
        this.host.snapshot()
      })
      .catch(() => undefined)
      .finally(() => (this.modelsLoading = false))
  }

  appliedPermission(s: Session): string | undefined {
    return (s as ClaudeSession).mode
  }

  async narrowPermission(_loc: Located, s: Session, mode: string): Promise<boolean> {
    try {
      await (s.q as Query).setPermissionMode(mode as PermissionMode)
    } catch {
      return false
    }
    ;(s as ClaudeSession).mode = mode
    return true
  }

  /**
   * 자동 모드는 모델·계정에 따라 쓸 수 없을 수 있다(ModelInfo.supportsAutoMode). 저장값이 자동인데 이 모델이 지원하지 않는다고
   * 확인되면 이번 프로세스만 수동(default)으로 바꾸고 알린다. 저장값은 그대로 둔다. 확인에 실패하거나 목록에 없는 모델이면 아무것도 하지 않는다.
   * 확인한 모드는 세션에 남긴다(자동은 지원을 확인하기 전까지 비운다).
   */
  private confirmMode(loc: Located, s: Session): void {
    const session = s as ClaudeSession
    const saved = permissionOf(loc.agent)
    const known = (mode: string): void => {
      session.mode = mode
      this.host.permissionChanged(loc.agent.id)
    }
    if (saved !== 'auto') return known(saved)
    session.mode = undefined
    const alias = this.selection(loc.agent).model
    const q = s.q as Query
    void q
      .supportedModels()
      .then((models) => {
        const m = models.find((x) => x.value === alias)
        if (this.host.sessionOf(loc.agent.id) !== s || permissionOf(loc.agent) !== 'auto') return
        if (!m) return // 목록에 없는 모델: 자동인지 알 수 없다
        if (m.supportsAutoMode !== false) return known('auto')
        void q.setPermissionMode('default').then(() => known('default'), () => undefined)
        this.host.state.item(loc, 'system', '선택한 모델이 자동 모드를 지원하지 않아 수동 모드로 실행합니다.')
      })
      .catch(() => undefined)
  }
}
