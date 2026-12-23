import fs from 'node:fs'
import { dialog, ipcMain, nativeTheme, shell } from 'electron'
import { accountLabel } from '../core/accountLabel'
import { orderStrings } from '../core/agentOrder'
import { resolveInside } from '../core/paths'
import { API_METHODS, type InvokeApi } from '../shared/api'
import { PROVIDERS } from '../shared/providers'
import type { Provider } from '../shared/types'
import { AGY_MISSING_MESSAGE, isAgyInstalled } from './antigravity/agyPath'
import { CommandService } from './claude/commandService'
import type { AppContext } from './context'
import { startMediaServer, type MediaServer } from './mediaServer'
import { buildSnapshot } from './snapshot'
import { restoreTabs } from './tabs'
import { mainWindow } from './window'

/** 렌더러가 부르는 메서드(InvokeApi)를 구현하고 등록한다. 앱이 끝날 때 부를 정리 함수를 돌려준다 */
export function registerIpc(ctx: AppContext): () => void {
  const { store, accounts, agents, files, refresher, push, pushSnapshot } = ctx
  const commands = new CommandService()
  /** 파일 창 미디어 서버(처음 필요할 때 시작) */
  let mediaServer: Promise<MediaServer> | undefined
  const closeMedia = (): void => void mediaServer?.then((m) => m.close())

  function requireProject(): string {
    const p = store.data.currentProject
    if (!p) throw new Error('프로젝트를 먼저 선택하세요.')
    return p
  }

  async function activateProject(project: string | undefined): Promise<void> {
    store.data.currentProject = project
    store.save()
    files.stopWatch()
    closeMedia()
    if (project) await files.startWatch(project)
    pushSnapshot()
    push({ type: 'files' })
  }

  const impl: InvokeApi = {
    async getState() {
      return buildSnapshot(ctx)
    },

    async addProject() {
      const options = { properties: ['openDirectory' as const], title: '프로젝트 폴더 선택' }
      const win = mainWindow()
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
      const svc = accounts.of(provider)
      const hadActive = !!svc.active()
      const error = await svc.addByLogin(pushSnapshot)
      if (error === undefined && !hadActive) void agents.startAll() // 첫 계정이 활성화됐으니 에이전트 프로세스 시작
      if (error === undefined) void refresher.usage(svc.list().at(-1)?.id)
      if (error === undefined) refresher.models(provider)
      return error
    },

    async cancelAddAccount(provider) {
      accounts.of(provider).cancelLogin()
    },

    async reorderAccounts(ids, provider) {
      accounts.of(provider).reorder(ids)
      pushSnapshot()
    },

    async refreshAccount(id) {
      const svc = accounts.of(accounts.providerOf(id))
      await svc.refreshStatus(id)
      pushSnapshot()
      await refresher.usage(id)
    },

    async switchAccount(id) {
      const provider = accounts.providerOf(id)
      if (!provider) throw new Error('존재하지 않는 계정입니다.')
      const svc = accounts.of(provider)
      const from = svc.active()
      const to = svc.get(id)
      svc.setActive(id)
      void refresher.usage(id)
      if (from && to && from.id !== to.id) {
        // 수동 전환도 로그를 남긴다(주체는 사용자). 로그는 프로젝트별이므로 현재 프로젝트에 기록.
        const project = store.data.currentProject
        if (project) store.addLog(project, { kind: 'account_switch', text: `계정 전환: ${accountLabel(from)} → ${accountLabel(to)}`, agentName: '사용자' })
      }
      if (from?.id !== to?.id) agents.restartAll(provider) // 그 제공자의 에이전트만 새로 시작(작업 중이면 중단)
      if (provider === 'antigravity') refresher.models('antigravity')
      pushSnapshot()
    },

    async removeAccount(id) {
      const provider = accounts.providerOf(id)
      if (!provider) return
      const svc = accounts.of(provider)
      const before = svc.active()?.id
      svc.remove(id)
      if (before !== svc.active()?.id) agents.restartAll(provider)
      if (provider === 'antigravity') refresher.models('antigravity')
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
      const active = accounts.claude.active()
      return commands.list(requireProject(), active ? accounts.claude.envFor(active) : { ...process.env })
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

    async fileSize(rel) {
      return files.fileSize(requireProject(), rel)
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

  return closeMedia
}
