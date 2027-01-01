import path from 'node:path'
import { agySelection, splitAgyModel } from '../../core/antigravityModels'
import { agyRejectedResetsAt } from '../../core/antigravityUsage'
import { narrowerPermission } from '../../core/delegatePermission'
import { parseSlash } from '../../core/codexCommands'
import type { AgentEvent } from '../../core/sdkMessages'
import type { Account, AgentPatch, AntigravityModelInfo, CommandInfo } from '../../shared/types'
import type { AccountService } from '../accountService'
import { CLIENT_VERSION, permissionOf } from '../agents/common'
import { StreamTools } from '../agents/streamTools'
import { prepareTranscript } from '../agents/transcripts'
import type { AgentHost, Connection, Located, Outgoing, ProviderAdapter, Session } from '../agents/types'
import type { CodexRpc } from '../codex/rpc'
import { hasAgySession, transferAgySession } from '../sessionTransfer'
import { RUN_CLI_DIR, writeRunSettings, writesInside } from './runPermissions'
import type { AgentRecord } from '../store'
import { AntigravityQuery } from './session'

/** 턴이 끝날 때 사용량을 다시 조회하는 최소 간격 */
const USAGE_INTERVAL_MS = 60_000

const queryOf = (s: Session): AntigravityQuery => s.q as AntigravityQuery

/** Antigravity: agy acp에 연결해 세션 하나를 이어 쓴다 */
export class AntigravityAdapter implements ProviderAdapter {
  readonly provider = 'antigravity'
  // agy는 Windows에서 PowerShell로 실행한다
  readonly shell = process.platform === 'win32' ? ('powershell' as const) : ('posix' as const)
  /** Antigravity가 제공하는 모델 목록(agy models). 비어 있으면 서버 기본값만 쓴다 */
  models: AntigravityModelInfo[] = []
  /** 도구로 부른 서브의 어댑터: auto가 아니면 파일 쓰기도 묻게 연다(runPermissions) */
  guardRun = false
  private guarded = new WeakSet<AntigravityQuery>()
  /** 계정별 마지막 사용량 조회 시각 */
  private usageAt = new Map<string, number>()
  private tools: StreamTools

  constructor(
    private host: AgentHost,
    readonly accounts: AccountService | undefined,
    /** agy acp 연결을 연다 */
    private connect: (account: Account, cwd: string, extraArgs?: string[]) => CodexRpc
  ) {
    this.tools = new StreamTools(host.files, host.subs)
  }

  open(loc: Located, account: Account): Connection {
    const { agent, project } = loc
    const { host } = this
    prepareTranscript(host.state, loc, account, this.accounts!, { has: hasAgySession, transfer: transferAgySession })
    agent.lastAccountId = account.id
    const guard = this.guardRun && permissionOf(agent) !== 'auto'
    if (guard) writeRunSettings(account.configDir)
    const rpc = this.connect(account, project, guard ? ['--cli_dir_name', RUN_CLI_DIR] : [])
    // 화면에 보인 값(selection, 권한 모드는 고른 적이 없으면 기본값)을 그대로 적용한다
    const { model, effort } = this.selection(agent)
    const q = new AntigravityQuery(
      rpc,
      { cwd: project, brainDir: path.join(account.configDir, '.gemini', 'antigravity-cli', 'brain'), resumeSessionId: agent.sessionId, model, effort, permission: permissionOf(agent), mcpUrl: () => host.mcpUrl(agent.id), onMode: () => host.permissionChanged(agent.id) },
      {
        approval: (tool, input, o) => host.approvals.request(agent.id, tool, input, o),
        // 편집 자동 수락: 작업 폴더 안의 파일 쓰기만 앱이 허용한다(묻는 규칙은 모드와 무관하게 걸린다)
        allowWrite: async (paths) => guard && permissionOf(agent) === 'accept-edits' && (await writesInside(project, paths))
      }
    )
    if (guard) this.guarded.add(q)
    return { q, proc: { pid: rpc.pid } }
  }

  /** 출력 스트림은 세션이 열린 뒤에 읽는다(이벤트는 그동안 쌓인다). 시작 실패(agy 없음 등)가 '프로세스 종료' 처리보다 먼저 오류로 표시되게 한다 */
  begin(_loc: Located, s: Session, pump: () => void, fail: (text: string, skipRepeat?: boolean) => void): void {
    // 앱을 켤 때마다 같은 오류가 쌓이지 않게 한다(skipRepeat)
    void queryOf(s).start(CLIENT_VERSION).then(pump, (e: Error) => fail(`Antigravity를 시작하지 못했습니다: ${e.message}`, true))
  }

  startTurn(s: Session, out: Outgoing): void {
    queryOf(s).startTurn(out.text, out.attachments)
  }

  events(raw: unknown): AgentEvent[] {
    return [raw as AgentEvent]
  }

  /** 저장된 값(강도가 붙은 예전 id 포함)을 계열·강도로 풀어, agy에 적용하는 값 그대로 보인다 */
  selection(agent: AgentRecord): { model: string; effort: string } {
    return agySelection(agent, this.models)
  }

  /**
   * agy가 알려 준 값만 받고(목록을 아직 못 받았으면 검증하지 않는다), 강도가 붙은 id는 나눈다.
   * 모델만 바꿨는데 지금 강도를 지원하지 않으면 그 모델의 기본 강도로 맞춘다.
   */
  checkPatch(agent: AgentRecord, patch: AgentPatch): AgentPatch {
    const models = this.models
    const picked = typeof patch.model === 'string' ? splitAgyModel(patch.model, models) : undefined
    if (picked && models.length > 0 && !models.some((m) => m.id === picked.model)) throw new Error('지원하지 않는 모델입니다.')
    const current = this.selection(agent)
    const info = models.find((m) => m.id === (picked?.model ?? current.model))
    if (typeof patch.effort === 'string' && info && !info.efforts.includes(patch.effort)) throw new Error('지원하지 않는 추론 강도입니다.')
    if (!picked) return patch
    const wanted = patch.effort ?? picked.effort ?? current.effort
    const effort = !info || info.efforts.includes(wanted) ? wanted : info.defaultEffort
    return { ...patch, model: picked.model, effort: effort || null }
  }

  /** 연결된 세션에 바로 알린다(모델은 다음 응답부터) */
  applySettings({ agent }: Located, s: Session, patch: AgentPatch): void {
    if (patch.model !== undefined || patch.effort !== undefined) {
      const { model, effort } = this.selection(agent)
      void queryOf(s).setModel(model, effort)
    }
    if (patch.permission !== undefined) void queryOf(s).setPermissionMode(permissionOf(agent))
  }

  /** 턴 중의 set_mode가 그 턴의 승인에 적용되는지 확인할 수 없어(agy), 턴이 시작된 뒤에는 이미 그 이하일 때만 true */
  async narrowPermission(_loc: Located, s: Session, mode: string): Promise<boolean> {
    const q = queryOf(s)
    // 묻는 규칙 없이 연 실행(auto로 시작)은 좁혀도 파일 쓰기를 묻지 않는다
    if (this.guardRun && mode !== 'auto' && !this.guarded.has(q)) return false
    const within = (): boolean => q.appliedPermission !== undefined && narrowerPermission('antigravity', q.appliedPermission, mode) === q.appliedPermission
    if (q.turnStarted) {
      const ok = within()
      void q.setPermissionMode(mode)
      return ok
    }
    await q.setPermissionMode(mode)
    return within()
  }

  appliedPermission(s: Session): string | undefined {
    return queryOf(s).appliedPermission
  }

  /** 고른 값이 있으면 agy에 실제로 적용된 값과 같게 맞춰, 화면과 agy가 어긋나지 않게 한다 */
  modelReported(agent: AgentRecord, model: string | undefined, effort: string | undefined): void {
    if (!model) return
    const next = { model, effort, modelSetting: agent.modelSetting === undefined ? undefined : model, effortSetting: agent.effortSetting === undefined && agent.modelSetting === undefined ? undefined : effort }
    if (agent.model === next.model && agent.effort === next.effort && agent.modelSetting === next.modelSetting && agent.effortSetting === next.effortSetting) return
    Object.assign(agent, next)
    for (const key of ['effort', 'modelSetting', 'effortSetting'] as const) if (agent[key] === undefined) delete agent[key]
    this.host.state.saved()
  }

  /** 앱이 직접 처리하는 것은 /model. 그 밖의 /명령(agy 스킬 등)은 본문 그대로 보낸다 */
  handleCommand(loc: Located, prompt: string): boolean {
    const { state } = this.host
    const cmd = parseSlash(prompt)
    if (cmd?.name !== 'model') return false
    if (cmd.arg) {
      this.host.update(loc.agent.id, { model: cmd.arg })
      const picked = splitAgyModel(cmd.arg, this.models).model
      const name = this.models.find((m) => m.id === picked)?.name ?? picked
      const notice = (ok: boolean): void => state.item(loc, 'system', ok ? `모델을 ${name}(으)로 바꿨습니다. 다음 응답부터 적용됩니다.` : `모델을 ${name}(으)로 바꾸지 못했습니다.`)
      const s = this.host.sessionOf(loc.agent.id)
      // 연결된 세션이 있으면 agy에 실제로 적용된 값을 보고 안내한다
      if (s) void queryOf(s).applied().then((m) => notice(m.model === picked))
      else notice(true)
    } else {
      const list = this.models.map((m) => m.id).join(', ')
      state.item(loc, 'system', `모델 id를 함께 입력하세요(/model <모델 id>). 사용 가능: ${list || '목록을 아직 받지 못했습니다'}`)
    }
    return true
  }

  /** 슬래시 메뉴: 앱이 처리하는 /model + agy가 알려 준 명령(스킬 등). 세션이 없으면 /model만 */
  commands(agentId: string): CommandInfo[] {
    const model: CommandInfo = { name: 'model', description: '다음 응답부터 쓸 모델을 바꿉니다', argumentHint: '<모델 id>' }
    const s = this.host.sessionOf(agentId)
    const own = s ? queryOf(s).listCommands() : []
    return [{ name: 'clear', description: '대화 내역을 비우고 새 대화를 시작합니다', argumentHint: '' }, model, ...own.filter((c) => c.name !== 'model' && c.name !== 'clear')]
  }

  toolStarted(loc: Located, ev: Extract<AgentEvent, { kind: 'tool' }>): void {
    this.tools.start(loc, ev)
  }

  toolEnded(id: string, ok: boolean): void {
    this.tools.end(id, ok)
  }

  /**
   * 사용량을 알려 주는 알림이 없어 턴이 끝날 때 조회한다(USAGE_INTERVAL_MS에 한 번까지).
   * 턴이 실패했으면 한도 오류가 문구로 알려지지 않은 경우를 위해 반드시 조회해, 가득 찬 구간이 있으면 한도로 보고 초기화 시각을 돌려준다.
   */
  async afterTurn(accountId: string, failed: boolean): Promise<number | undefined> {
    const now = Date.now()
    if (!failed && now - (this.usageAt.get(accountId) ?? 0) < USAGE_INTERVAL_MS) return undefined
    this.usageAt.set(accountId, now)
    const resetsAt = await this.limitResetsAt(accountId)
    this.host.snapshot()
    return failed ? resetsAt : undefined
  }

  async limitResetsAt(accountId: string): Promise<number | undefined> {
    const accounts = this.accounts!
    await accounts.fetchUsage(accountId).catch(() => undefined)
    return agyRejectedResetsAt(accounts.get(accountId)?.usage, Date.now())
  }
}
