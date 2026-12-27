import fs from 'node:fs'
import path from 'node:path'
import { BrowserWindow } from 'electron'
import { EVENT_CHANNEL } from '../shared/api'
import type { PushEvent } from '../shared/types'

const here = import.meta.dirname
let win: BrowserWindow | undefined

export function mainWindow(): BrowserWindow | undefined {
  return win
}

export function push(e: PushEvent): void {
  if (win && !win.isDestroyed()) win.webContents.send(EVENT_CHANNEL, e)
}

function preloadPath(): string {
  // package.json이 "type": "module"이면 electron-vite가 .mjs로, 아니면 .js로 내보낸다.
  const base = path.join(here, '../preload')
  return fs.existsSync(path.join(base, 'index.mjs')) ? path.join(base, 'index.mjs') : path.join(base, 'index.js')
}

export function createWindow(): void {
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
