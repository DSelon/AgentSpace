import { codexCommandList, parseSlash } from '../../core/codexCommands'
import { codexRejectedResetsAt } from '../../core/codexUsage'
import { narrowerPermission } from '../../core/delegatePermission'
import { codexModelName } from '../../core/modelName'
import type { AgentEvent } from '../../core/sdkMessages'
import type { Account, AgentPatch, CodexModelInfo, CommandInfo } from '../../shared/types'
import type { AccountService } from '../accountService'
import { assertAllowed, CLIENT_VERSION, permissionOf } from '../agents/common'
import { StreamTools } from '../agents/streamTools'
import { prepareTranscript } from '../agents/transcripts'
import type { AgentHost, Connection, Located, Outgoing, ProviderAdapter, Session } from '../agents/types'
import { hasCodexSession, transferCodexSession } from '../sessionTransfer'
import type { AgentRecord } from '../store'
import type { CodexRpc } from './rpc'
import { CodexQuery } from './session'

const queryOf = (s: Session): CodexQuery => s.q as CodexQuery

/** Codex: codex app-server에 연결해 thread 하나를 이어 쓴다 */
export class CodexAdapter implements ProviderAdapter {
  readonly provider = 'codex'
  // 명령은 powershell -Command 등으로 감싸져 와 안쪽 셸은 해석할 때 정해진다
  readonly shell = 'posix' as const
  /** Codex가 제공하는 모델 목록(model/list). 비어 있으면 서버 기본값만 쓴다 */
  models: CodexModelInfo[] = []
  private tools: StreamTools

  constructor(
    private host: AgentHost,
    readonly accounts: AccountService | undefined,
    /** codex app-server 연결을 연다 */
    private connect: (env: NodeJS.ProcessEnv, cwd: string) => CodexRpc
  ) {
    this.tools = new StreamTools(host.files, host.subs)
  }

  open(loc: Located, account: Account): Connection {
    const { agent, project } = loc
    const { host } = this
    const accounts = this.accounts!
    prepareTranscript(host.state, loc, account, accounts, { has: hasCodexSession, transfer: transferCodexSession })
    agent.lastAccountId = account.id
    const rpc = this.connect(accounts.envFor(account) as NodeJS.ProcessEnv, project)
    const q = new CodexQuery(
      rpc,
      { cwd: project, resumeThreadId: agent.sessionId, model: agent.modelSetting, effort: agent.effortSetting, permission: agent.permissionSetting, name: agent.name, mcpUrl: () => host.mcpUrl(agent.id) },
      {
        approval: (tool, input, o) => host.approvals.request(agent.id, tool, input, o),
        question: (input) => host.questions.request(agent.id, input)
      }
    )
    return { q, proc: { pid: rpc.pid } }
  }

  begin(_loc: Located, s: Session, pump: () => void, fail: (text: string) => void): void {
    void queryOf(s).start(CLIENT_VERSION).catch((e: Error) => fail(`Codex를 시작하지 못했습니다: ${e.message}`))
    pump()
  }

  startTurn(s: Session, out: Outgoing): void {
    queryOf(s).startTurn(out.text, out.attachments)
  }

  events(raw: unknown): AgentEvent[] {
    return [raw as AgentEvent]
  }

  /** 고른 모델의 정보. 목록에 없으면 서버 기본 모델 */
  private modelInfo(agent: AgentRecord): CodexModelInfo | undefined {
    return this.models.find((x) => x.id === agent.modelSetting) ?? this.models.find((x) => x.isDefault) ?? this.models[0]
  }

  selection(agent: AgentRecord): { model: string; effort: string } {
    const m = this.modelInfo(agent)
    return { model: agent.modelSetting ?? m?.id ?? '', effort: agent.effortSetting ?? m?.defaultEffort ?? '' }
  }

  /** Codex가 알려 준 모델·추론 강도만 받는다(목록을 아직 못 받았으면 값을 검증하지 않는다) */
  checkPatch(agent: AgentRecord, patch: AgentPatch): AgentPatch {
    if (this.models.length === 0) return patch
    assertAllowed(patch.model, this.models.map((m) => m.id), '모델')
    const model = typeof patch.model === 'string' ? this.models.find((m) => m.id === patch.model) : this.modelInfo(agent)
    if (model && model.efforts.length > 0) assertAllowed(patch.effort, model.efforts, '추론 강도')
    return patch
  }

  /** 다음 턴을 보낼 때 바뀐 값이 함께 간다 */
  applySettings({ agent }: Located, s: Session, patch: AgentPatch): void {
    const q = queryOf(s)
    if (patch.model !== undefined) void q.setModel(agent.modelSetting)
    if (patch.effort !== undefined) void q.setEffort(agent.effortSetting)
    if (patch.permission !== undefined) void q.setPermissionMode(permissionOf(agent))
  }

  /** app-server는 진행 중인 턴의 승인 정책·샌드박스를 바꾸지 못한다(turn/settings/update에 없다) */
  async narrowPermission(_loc: Located, s: Session, mode: string): Promise<boolean> {
    const q = queryOf(s)
    await q.setPermissionMode(mode)
    const turn = q.turnPermission
    return turn === undefined || narrowerPermission('codex', turn, mode) === turn
  }

  appliedPermission(s: Session): string | undefined {
    return queryOf(s).turnPermission
  }

  modelReported(agent: AgentRecord, model: string | undefined): void {
    this.host.state.setModel(agent, model)
  }

  /** 앱이 직접 처리하는 것은 /compact, /model. 스킬(/이름)은 본문 그대로 보낸다(CodexQuery가 스킬 아이템으로 바꾼다) */
  handleCommand(loc: Located, prompt: string, busy: boolean): boolean {
    const { state } = this.host
    const cmd = parseSlash(prompt)
    if (cmd?.name === 'compact') {
      if (busy) throw new Error('작업 중에는 /compact를 사용할 수 없습니다. 먼저 중단하세요.')
      const s = this.host.sessionOf(loc.agent.id)
      if (!s) throw new Error('Codex가 아직 시작되지 않았습니다. 잠시 뒤 다시 시도하세요.')
      s.busy = true
      s.interrupted = false
      state.setStatus(loc.agent.id, 'running')
      state.item(loc, 'system', '대화를 압축합니다.')
      queryOf(s).compact()
      return true
    }
    if (cmd?.name === 'model') {
      if (cmd.arg) {
        this.host.update(loc.agent.id, { model: cmd.arg })
        state.item(loc, 'system', `모델을 ${this.models.find((m) => m.id === cmd.arg)?.name ?? codexModelName(cmd.arg) ?? cmd.arg}(으)로 바꿨습니다. 다음 턴부터 적용됩니다.`)
      } else {
        const list = this.models.map((m) => m.id).join(', ')
        state.item(loc, 'system', `모델 id를 함께 입력하세요(/model <모델 id>). 사용 가능: ${list || '목록을 아직 받지 못했습니다'}`)
      }
      return true
    }
    return false
  }

  /** 슬래시 메뉴: 앱이 처리하는 명령 + 그 작업 폴더에서 쓸 수 있는 스킬(세션이 없으면 명령만) */
  async commands(agentId: string): Promise<CommandInfo[]> {
    const s = this.host.sessionOf(agentId)
    const skills = s && (await queryOf(s).listSkills().catch(() => []))
    return codexCommandList(skills ?? [])
  }

  toolStarted(loc: Located, ev: Extract<AgentEvent, { kind: 'tool' }>): void {
    this.tools.start(loc, ev)
  }

  toolEnded(id: string, ok: boolean): void {
    this.tools.end(id, ok)
  }

  async limitResetsAt(accountId: string): Promise<number | undefined> {
    const accounts = this.accounts!
    await accounts.fetchUsage(accountId).catch(() => undefined)
    return codexRejectedResetsAt(accounts.get(accountId)?.usage, Date.now())
  }
}
