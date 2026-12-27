import fs from 'node:fs'
import path from 'node:path'
import { app, BrowserWindow, Menu, nativeTheme, shell } from 'electron'
import { coalesce } from '../core/coalesce'
import { AgentManager } from './agentManager'
import type { AppContext } from './context'
import { FileService } from './fileService'
import { registerIpc } from './ipc'
import { ProviderAccounts } from './providerAccounts'
import { Refresher } from './refresher'
import { buildSnapshot } from './snapshot'
import { Store } from './store'
import { createWindow, push } from './window'

// 앱의 부품을 만들어 잇고, 시작·종료 순서를 정한다. IPC는 ipc.ts, 창은 window.ts, 화면에 보내는 상태는 snapshot.ts.

const userData = app.getPath('userData')
const store = new Store(path.join(userData, 'agentspace.json'))
const accounts = new ProviderAccounts(store, userData, (url) => void shell.openExternal(url))

// 상태 변경 알림은 짧은 시간 안의 중복을 모아 한 번만 보낸다.
const pushSnapshot = coalesce(() => push({ type: 'snapshot', snapshot: buildSnapshot(ctx) }), 80)

const files: FileService = new FileService(store, {
  onSnapshotChange: pushSnapshot,
  onFilesChange: () => push({ type: 'files' }),
  runningAgentNames: (project) => agents.runningNames(project),
  runningSubagents: (project) => agents.runningSubagents(project),
  subagentName: (agentId, subId) => agents.subagentName(agentId, subId),
  trashItem: (abs) => shell.trashItem(abs)
})
const agents: AgentManager = new AgentManager(store, accounts.claude, files, { snapshot: pushSnapshot, push }, accounts.codex, undefined, undefined, accounts.antigravity)
const refresher = new Refresher(accounts, agents, pushSnapshot)
const ctx: AppContext = { store, accounts, agents, files, refresher, push, pushSnapshot }
const closeMedia = registerIpc(ctx)

void app.whenReady().then(async () => {
  Menu.setApplicationMenu(null) // 기본 메뉴 바 제거
  nativeTheme.themeSource = store.data.settings.theme
  createWindow()
  void agents.startAll() // 모든 프로젝트의 모든 에이전트 프로세스 시작
  agents.sweepResets() // 앱이 꺼져 있는 동안 지난 한도 초기화를 즉시 기록
  const current = store.data.currentProject
  if (current && fs.existsSync(current)) await files.startWatch(current)
  refresher.start()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('before-quit', () => {
  for (const svc of accounts.all()) svc.cancelLogin()
  agents.shutdown()
  files.stopWatch()
  closeMedia()
  store.flush()
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
