import { accountLabel } from '../core/accountLabel'
import fs from 'node:fs'
import path from 'node:path'
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, shell } from 'electron'
import { coalesce } from '../core/coalesce'
import { resolveInside } from '../core/paths'
import { nextUsageReset } from '../core/limits'
import { API_METHODS, EVENT_CHANNEL, type InvokeApi, type PushEvent, type Snapshot } from '../shared/types'
import { AccountService } from './accountService'
import { AgentManager } from './agentManager'
import { CommandService } from './commandService'
import { FileService } from './fileService'
import { restoreTabs } from './tabs'
import { Store } from './store'

const here = import.meta.dirname
const USAGE_POLL_MS = 5 * 60 * 1000
let win: BrowserWindow | undefined

const store = new Store(path.join(app.getPath('userData'), 'agentspace.json'))
const accounts = new AccountService(store, path.join(app.getPath('userData'), 'accounts'))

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
const agents: AgentManager = new AgentManager(store, accounts, files, { snapshot: pushSnapshot, push })

async function activateProject(project: string | undefined): Promise<void> {
  store.data.currentProject = project
  store.save()
  files.stopWatch()
  if (project) await files.startWatch(project)
  pushSnapshot()
  push({ type: 'files' })
}

let usageResetTimer: NodeJS.Timeout | undefined

/** 실행 없이 사용량을 조회해 반영한다(SDK usage 조회). 앱 시작, 계정 추가/전환/새로고침, 주기적으로, 사용 중인 계정의 구간 초기화 시각이 지나면 호출. */
async function refreshUsage(id: string | undefined): Promise<void> {
  if (!id) return
  await accounts.fetchUsage(id)
  pushSnapshot()
  // 사용 중인 계정의 구간이 초기화되면 바로 다시 조회한다(그사이 지난 구간은 0%로 보인다)
  clearTimeout(usageResetTimer)
  const next = nextUsageReset(accounts.active()?.usage, Date.now())
  if (next !== undefined) usageResetTimer = setTimeout(() => void refreshUsage(accounts.active()?.id), Math.min(next - Date.now() + 1000, 2 ** 31 - 1))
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

  async setSettings(patch) {
    store.data.settings = { ...store.data.settings, ...patch }
    nativeTheme.themeSource = store.data.settings.theme
    store.save()
    pushSnapshot()
  },

  async addAccount() {
    const hadActive = !!accounts.active()
    const error = await accounts.addByLogin(pushSnapshot)
    if (error === undefined && !hadActive) void agents.startAll() // 첫 계정이 활성화됐으니 에이전트 프로세스 시작
    if (error === undefined) void refreshUsage(store.data.accounts.at(-1)?.id)
    return error
  },

  async cancelAddAccount() {
    accounts.cancelLogin()
  },

  async reorderAccounts(ids) {
    accounts.reorder(ids)
    pushSnapshot()
  },

  async refreshAccount(id) {
    await accounts.refreshStatus(id)
    pushSnapshot()
    await refreshUsage(id)
  },

  async switchAccount(id) {
    const from = accounts.active()
    const to = accounts.get(id)
    accounts.setActive(id)
    void refreshUsage(id)
    if (from && to && from.id !== to.id) {
      // 수동 전환도 로그를 남긴다(주체는 사용자). 로그는 프로젝트별이므로 현재 프로젝트에 기록.
      const project = store.data.currentProject
      if (project) store.addLog(project, { kind: 'account_switch', text: `계정 전환: ${accountLabel(from)} → ${accountLabel(to)}`, agentName: '사용자' })
    }
    if (from?.id !== to?.id) agents.restartAll() // 전원 새로 시작(작업 중이면 중단)
    pushSnapshot()
  },

  async removeAccount(id) {
    const before = accounts.active()?.id
    accounts.remove(id)
    if (before !== accounts.active()?.id) agents.restartAll()
    pushSnapshot()
  },

  async createAgent(name) {
    return agents.create(requireProject(), name)
  },

  async renameAgent(id, name) {
    agents.rename(id, name)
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

  async listCommands() {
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

  async readImage(mdRel, src) {
    return files.readImage(requireProject(), mdRel, src)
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
    for (const a of [...store.data.accounts]) {
      await accounts.refreshStatus(a.id)
      pushSnapshot()
      await refreshUsage(a.id)
    }
  })()
  setInterval(() => void refreshUsage(accounts.active()?.id), USAGE_POLL_MS) // 사용 중인 계정만 주기 갱신
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('before-quit', () => {
  accounts.cancelLogin()
  agents.shutdown()
  files.stopWatch()
  store.flush()
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
