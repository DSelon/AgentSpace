import { accountLabel } from '../core/accountLabel'
import fs from 'node:fs'
import path from 'node:path'
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, shell } from 'electron'
import { orderStrings } from '../core/agentOrder'
import { coalesce } from '../core/coalesce'
import { resolveInside } from '../core/paths'
import { nextUsageReset } from '../core/limits'
import { API_METHODS, EVENT_CHANNEL, PROVIDERS, type AntigravityModelInfo, type CodexModelInfo, type InvokeApi, type Provider, type PushEvent, type Snapshot } from '../shared/types'
import { AccountService } from './accountService'
import { AgentManager } from './agentManager'
import { AntigravityAccountService } from './antigravity/accountService'
import { AGY_MISSING_MESSAGE, isAgyInstalled } from './antigravity/agyPath'
import { CodexAccountService } from './codex/accountService'
import { CommandService } from './commandService'
import { FileService } from './fileService'
import { startMediaServer, type MediaServer } from './mediaServer'
import { restoreTabs } from './tabs'
import { Store } from './store'

const here = import.meta.dirname
const USAGE_POLL_MS = 5 * 60 * 1000
let win: BrowserWindow | undefined
/** 파일 창 미디어 서버(처음 필요할 때 시작) */
let mediaServer: Promise<MediaServer> | undefined

const store = new Store(path.join(app.getPath('userData'), 'agentspace.json'))
const accounts = new AccountService(store, path.join(app.getPath('userData'), 'accounts'))
// Codex 계정은 Claude 계정과 폴더·목록·활성 계정·한도 상태가 완전히 따로다
const codexAccounts = new CodexAccountService(store, path.join(app.getPath('userData'), 'codex-accounts'), { openUrl: (url) => void shell.openExternal(url) })
// Antigravity 계정도 폴더·목록·활성 계정·한도 상태가 따로다(계정 폴더가 agy의 홈이 된다)
const antigravityAccounts = new AntigravityAccountService(store, path.join(app.getPath('userData'), 'antigravity-accounts'))

/** 제공자의 계정 서비스 */
const serviceOf = (provider: Provider | undefined): AccountService => (provider === 'codex' ? codexAccounts : provider === 'antigravity' ? antigravityAccounts : accounts)
/** 계정 id가 속한 제공자(없으면 undefined) */
const providerOfAccount = (id: string): Provider | undefined => PROVIDERS.find((p) => serviceOf(p).get(id))

function push(e: PushEvent): void {
  if (win && !win.isDestroyed()) win.webContents.send(EVENT_CHANNEL, e)
}

function requireProject(): string {
  const p = store.data.currentProject
  if (!p) throw new Error('프로젝트를 먼저 선택하세요.')
  return p
}

function buildSnapshot(): Snapshot {
  const project = store.data.currentProject
  return {
    settings: store.data.settings,
    accounts: store.data.accounts,
    activeAccountId: store.data.activeAccountId,
    addingAccount: accounts.adding,
    codexAccounts: store.data.codexAccounts ?? [],
    activeCodexAccountId: store.data.activeCodexAccountId,
    addingCodexAccount: codexAccounts.adding,
    antigravityAccounts: store.data.antigravityAccounts ?? [],
    activeAntigravityAccountId: store.data.activeAntigravityAccountId,
    addingAntigravityAccount: antigravityAccounts.adding,
    antigravityModels,
    agyInstalled: isAgyInstalled(),
    codexModels,
    claudeModels: agents.claudeModelList(),
    projects: store.data.projects,
    currentProject: project,
    agents: project ? agents.metas(project) : [],
    logs: project ? (store.data.logs[project] ?? []) : [],
    marks: project ? files.marks(project) : {}
  }
}

// 상태 변경 알림은 짧은 시간 안의 중복을 모아 한 번만 보낸다.
const pushSnapshot = coalesce(() => push({ type: 'snapshot', snapshot: buildSnapshot() }), 80)

const files: FileService = new FileService(store, {
  onSnapshotChange: pushSnapshot,
  onFilesChange: () => push({ type: 'files' }),
  runningAgentNames: (project) => agents.runningNames(project),
  runningSubagents: (project) => agents.runningSubagents(project),
  subagentName: (agentId, subId) => agents.subagentName(agentId, subId),
  trashItem: (abs) => shell.trashItem(abs)
})
const commands = new CommandService()
const agents: AgentManager = new AgentManager(store, accounts, files, { snapshot: pushSnapshot, push }, codexAccounts, undefined, undefined, antigravityAccounts)
let codexModels: CodexModelInfo[] = []
let antigravityModels: AntigravityModelInfo[] = []

/** Codex가 제공하는 모델 목록을 읽어 반영한다(실패하면 이전 목록 유지) */
async function refreshCodexModels(): Promise<void> {
  const list = await codexAccounts.listModels()
  if (list.length === 0) return
  codexModels = list
  agents.setCodexModels(list)
}

/** Antigravity가 제공하는 모델 목록을 읽어 반영한다(실패하면 이전 목록 유지) */
async function refreshAntigravityModels(): Promise<void> {
  const list = await antigravityAccounts.listModels()
  if (list.length === 0) return
  antigravityModels = list
  agents.setAntigravityModels(list)
}

async function activateProject(project: string | undefined): Promise<void> {
  store.data.currentProject = project
  store.save()
  files.stopWatch()
  void mediaServer?.then((m) => m.close())
  if (project) await files.startWatch(project)
  pushSnapshot()
  push({ type: 'files' })
}

const usageResetTimers: Partial<Record<Provider, NodeJS.Timeout>> = {}

/** 실행 없이 사용량을 조회해 반영한다(Claude: SDK usage 조회, Codex: account/rateLimits/read, Antigravity: agy usage --json). 앱 시작, 계정 추가/전환/새로고침, 주기적으로, 사용 중인 계정의 구간 초기화 시각이 지나면 호출. */
async function refreshUsage(id: string | undefined): Promise<void> {
  if (!id) return
  const provider = providerOfAccount(id)
  if (!provider) return
  const svc = serviceOf(provider)
  await svc.fetchUsage(id)
  pushSnapshot()
  // 사용 중인 계정의 구간이 초기화되면 바로 다시 조회한다(그사이 지난 구간은 0%로 보인다)
  clearTimeout(usageResetTimers[provider])
  const next = nextUsageReset(svc.active()?.usage, Date.now())
  if (next !== undefined) usageResetTimers[provider] = setTimeout(() => void refreshUsage(svc.active()?.id), Math.min(next - Date.now() + 1000, 2 ** 31 - 1))
}

const impl: InvokeApi = {
  async getState() {
    return buildSnapshot()
  },

  async addProject() {
    const options = { properties: ['openDirectory' as const], title: '프로젝트 폴더 선택' }
    const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
    const chosen = result.filePaths[0]
    if (result.canceled || !chosen) return
    if (!store.data.projects.includes(chosen)) {
      store.data.projects.push(chosen)
      agents.startProject(chosen)
    }
    await activateProject(chosen)
  },

  async selectProject(project) {
    if (!store.data.projects.includes(project)) throw new Error('등록되지 않은 프로젝트입니다.')
    if (!fs.existsSync(project)) throw new Error('폴더를 찾을 수 없습니다.')
    await activateProject(project)
  },

  async removeProject(project) {
    const list = store.data.projects
    const i = list.indexOf(project)
    if (i < 0) return
    agents.stopProject(project)
    list.splice(i, 1)
    if (store.data.currentProject === project) await activateProject(list[0])
    else pushSnapshot()
    store.save()
  },

  async reorderProjects(paths) {
    store.data.projects = orderStrings(store.data.projects, paths)
    store.save()
    pushSnapshot()
  },

  async setSettings(patch) {
    store.data.settings = { ...store.data.settings, ...patch }
    nativeTheme.themeSource = store.data.settings.theme
    store.save()
    pushSnapshot()
  },

  async addAccount(provider) {
    if (provider === 'antigravity' && !isAgyInstalled()) return AGY_MISSING_MESSAGE
    const svc = serviceOf(provider)
    const hadActive = !!svc.active()
    const error = await svc.addByLogin(pushSnapshot)
    if (error === undefined && !hadActive) void agents.startAll() // 첫 계정이 활성화됐으니 에이전트 프로세스 시작
    if (error === undefined) void refreshUsage(svc.list().at(-1)?.id)
    if (error === undefined && provider === 'codex') void refreshCodexModels()
    if (error === undefined && provider === 'antigravity') void refreshAntigravityModels()
    return error
  },

  async cancelAddAccount(provider) {
    serviceOf(provider).cancelLogin()
  },

  async reorderAccounts(ids, provider) {
    serviceOf(provider).reorder(ids)
    pushSnapshot()
  },

  async refreshAccount(id) {
    const svc = serviceOf(providerOfAccount(id))
    await svc.refreshStatus(id)
    pushSnapshot()
    await refreshUsage(id)
  },

  async switchAccount(id) {
    const provider = providerOfAccount(id)
    if (!provider) throw new Error('존재하지 않는 계정입니다.')
    const svc = serviceOf(provider)
    const from = svc.active()
    const to = svc.get(id)
    svc.setActive(id)
    void refreshUsage(id)
    if (from && to && from.id !== to.id) {
      // 수동 전환도 로그를 남긴다(주체는 사용자). 로그는 프로젝트별이므로 현재 프로젝트에 기록.
      const project = store.data.currentProject
      if (project) store.addLog(project, { kind: 'account_switch', text: `계정 전환: ${accountLabel(from)} → ${accountLabel(to)}`, agentName: '사용자' })
    }
    if (from?.id !== to?.id) agents.restartAll(provider) // 그 제공자의 에이전트만 새로 시작(작업 중이면 중단)
    if (provider === 'antigravity') void refreshAntigravityModels()
    pushSnapshot()
  },

  async removeAccount(id) {
    const provider = providerOfAccount(id)
    if (!provider) return
    const svc = serviceOf(provider)
    const before = svc.active()?.id
    svc.remove(id)
    if (before !== svc.active()?.id) agents.restartAll(provider)
    if (provider === 'antigravity') void refreshAntigravityModels()
    pushSnapshot()
  },

  async createAgent(name, provider) {
    const chosen: Provider = provider && PROVIDERS.includes(provider) ? provider : 'claude'
    if (chosen === 'antigravity' && !isAgyInstalled()) throw new Error(AGY_MISSING_MESSAGE)
    return agents.create(requireProject(), name, chosen)
  },

  async renameAgent(id, name) {
    agents.rename(id, name)
  },

  async reorderAgents(ids) {
    agents.reorder(requireProject(), ids)
  },

  async deleteAgent(id) {
    agents.delete(id)
  },

  async updateAgent(id, patch) {
    agents.update(id, patch)
  },

  async answerApproval(agentId, requestId, decision) {
    agents.answerApproval(agentId, requestId, decision)
  },

  async answerQuestion(agentId, requestId, answer) {
    agents.answerQuestion(agentId, requestId, answer)
  },

  async sendMessage(id, text, attachments) {
    agents.send(id, text, attachments)
  },

  async listCommands(agentId) {
    const provider = agentId ? store.findAgent(agentId)?.agent.provider : undefined
    if (agentId && provider === 'codex') return agents.codexCommands(agentId)
    if (agentId && provider === 'antigravity') return agents.agyCommands(agentId)
    const active = accounts.active()
    return commands.list(requireProject(), active ? accounts.envFor(active) : { ...process.env })
  },

  async stopAgent(id) {
    agents.stop(id)
  },

  async agentItems(id) {
    return agents.items(id)
  },

  async fileTree() {
    const project = store.data.currentProject
    return project ? files.tree(project) : []
  },

  async fileChildren(rel) {
    return files.children(requireProject(), rel)
  },

  async readFile(rel) {
    return files.read(requireProject(), rel)
  },

  async writeFile(rel, content) {
    await files.write(requireProject(), rel, content)
  },

  async getTabs(project) {
    const saved = store.data.tabs?.[project]
    if (!saved) return undefined
    return restoreTabs(saved, new Set(store.agentsOf(project).map((a) => a.id)), (rel) => {
      try {
        return fs.statSync(resolveInside(project, rel), { throwIfNoEntry: false })?.isFile() ?? false
      } catch {
        return false
      }
    })
  },

  async setTabs(project, tabs) {
    ;(store.data.tabs ??= {})[project] = tabs
    store.save()
  },

  async createEntry(parentRel, name, isDir) {
    return files.createEntry(requireProject(), parentRel, name, isDir)
  },

  async renameEntry(rel, name) {
    return files.renameEntry(requireProject(), rel, name)
  },

  async deleteEntry(rel, permanent) {
    await files.deleteEntry(requireProject(), rel, permanent === true)
  },

  async pasteEntry(srcRel, destDirRel, move) {
    return files.pasteEntry(requireProject(), srcRel, destDirRel, move)
  },

  async mediaBase() {
    mediaServer ??= startMediaServer((rel) => files.mediaPath(requireProject(), rel))
    return (await mediaServer).base
  },

  async readImage(mdRel, src) {
    return files.readImage(requireProject(), mdRel, src)
  },

  async readChatImage(src) {
    return files.readChatImage(requireProject(), src)
  },

  async readGeneratedImage(file) {
    return agents.readGeneratedImage(file)
  },

  async resolveFileLinks(mdRel, targets) {
    return files.resolveFileLinks(requireProject(), mdRel, targets)
  },

  async openExternal(url) {
    // 링크는 앱 안에서 열지 않고 기본 브라우저로. 안전한 스킴만 허용한다.
    if (/^(https?|mailto):/i.test(url)) await shell.openExternal(url)
  }
}

for (const method of API_METHODS) {
  ipcMain.handle(method, (_event, ...args: unknown[]) => (impl[method] as unknown as (...a: unknown[]) => unknown)(...args))
}

function preloadPath(): string {
  // package.json이 "type": "module"이면 electron-vite가 .mjs로, 아니면 .js로 내보낸다.
  const base = path.join(here, '../preload')
  return fs.existsSync(path.join(base, 'index.mjs')) ? path.join(base, 'index.mjs') : path.join(base, 'index.js')
}

function createWindow(): void {
  win = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 960,
    minHeight: 600,
    title: 'AgentSpace',
    icon: path.join(here, '../../build/icon.png'),
    // 검증 전용: AGENTSPACE_HEADLESS=1이면 창을 띄우지 않고(포커스 미취득) 숨김 상태로 렌더링한다. 평소 동작에는 영향 없음.
    show: process.env['AGENTSPACE_HEADLESS'] !== '1',
    webPreferences: {
      backgroundThrottling: process.env['AGENTSPACE_HEADLESS'] !== '1',
      preload: preloadPath(),
      contextIsolation: true,
      nodeIntegration: false,
      // ESM(.mjs) preload는 sandbox 렌더러에서 로드되지 않아 끈다. contextIsolation은 유지한다.
      sandbox: false
    }
  })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (e, url) => {
    if (url !== win?.webContents.getURL()) e.preventDefault()
  })
  const devUrl = process.env['ELECTRON_RENDERER_URL']
  if (devUrl) void win.loadURL(devUrl)
  else void win.loadFile(path.join(here, '../renderer/index.html'))
}

void app.whenReady().then(async () => {
  Menu.setApplicationMenu(null) // 기본 메뉴 바 제거
  nativeTheme.themeSource = store.data.settings.theme
  createWindow()
  void agents.startAll() // 모든 프로젝트의 모든 에이전트 프로세스 시작
  agents.sweepResets() // 앱이 꺼져 있는 동안 지난 한도 초기화를 즉시 기록
  const current = store.data.currentProject
  if (current && fs.existsSync(current)) await files.startWatch(current)
  void (async () => {
    for (const svc of [accounts, codexAccounts, antigravityAccounts]) {
      for (const a of [...svc.list()]) {
        await svc.refreshStatus(a.id)
        pushSnapshot()
        await refreshUsage(a.id)
      }
    }
  })()
  void refreshCodexModels()
  void refreshAntigravityModels()
  setInterval(() => {
    // 사용 중인 계정만 주기 갱신(제공자별)
    void refreshUsage(accounts.active()?.id)
    void refreshUsage(codexAccounts.active()?.id)
    void refreshUsage(antigravityAccounts.active()?.id)
  }, USAGE_POLL_MS)
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('before-quit', () => {
  accounts.cancelLogin()
  codexAccounts.cancelLogin()
  antigravityAccounts.cancelLogin()
  agents.shutdown()
  files.stopWatch()
  void mediaServer?.then((m) => m.close())
  store.flush()
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
