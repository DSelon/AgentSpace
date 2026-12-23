import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, type AgentMeta, type Snapshot } from '../../shared/types'
import { DialogProvider } from './Dialogs'
import { AvatarColorContext, type AvatarColors } from './Initials'
import { LeftPanel } from './LeftPanel'

const originalWindow = globalThis.window

afterEach(() => {
  if (originalWindow === undefined) delete (globalThis as { window?: unknown }).window
  else globalThis.window = originalWindow
})

function makeSnap(agents: AgentMeta[], over: Partial<Snapshot> = {}): Snapshot {
  return {
    agents,
    accounts: [],
    addingAccount: false,
    codexAccounts: [],
    addingCodexAccount: false,
    antigravityAccounts: [],
    addingAntigravityAccount: false,
    antigravityModels: [],
    agyInstalled: true,
    codexModels: [],
    claudeModels: [],
    projects: ['C:/proj'],
    currentProject: 'C:/proj',
    logs: [],
    marks: {},
    settings: DEFAULT_SETTINGS,
    ...over
  }
}

function renderPanel(snap: Snapshot): string {
  globalThis.window = { api: {} } as never
  const avatarColors: AvatarColors = new Map(snap.agents.map((a) => [a.name, { fg: a.avatarFg, bg: a.avatarBg, provider: a.provider }]))
  return renderToStaticMarkup(
    createElement(
      DialogProvider,
      null,
      createElement(
        AvatarColorContext.Provider,
        { value: avatarColors },
        createElement(LeftPanel, { snap, selectedId: undefined, onSelect: () => undefined })
      )
    )
  )
}

describe('LeftPanel', () => {
  it('이름이 같은 에이전트도 각자 고른 초상화 색을 표시한다', () => {
    const html = renderPanel(
      makeSnap([
        { id: 'a1', name: '작업자', provider: 'claude', subagents: [], status: 'idle', avatarFg: 'red', avatarBg: 'blue', modelSetting: 'opus', effortSetting: 'medium', permissionSetting: 'auto' },
        { id: 'a2', name: '작업자', provider: 'codex', subagents: [], status: 'idle', avatarFg: 'green', avatarBg: 'yellow', modelSetting: '', effortSetting: '', permissionSetting: 'default' }
      ])
    )
    const iniStyles = [...html.matchAll(/<button class="agent-avatar pick"[^>]*><span class="ini"(?: style="([^"]*)")?/g)].map((m) => m[1] ?? '')
    expect(iniStyles).toEqual([
      '--ini-fg:var(--pc-red);--ini-bg:var(--pb-blue)',
      '--ini-fg:var(--pc-green);--ini-bg:var(--pb-yellow)'
    ])
  })

  it('Antigravity는 목록이 없거나 강도가 없는 모델에서 "기본" 칩을 그리지 않는다', () => {
    const html = renderPanel(
      makeSnap(
        [
          { id: 'g1', name: '비어있음', provider: 'antigravity', subagents: [], status: 'idle', modelSetting: '', effortSetting: '', permissionSetting: 'default' },
          { id: 'g2', name: '강도없음', provider: 'antigravity', subagents: [], status: 'idle', modelSetting: 'gemini-pro-orchestrator', effortSetting: '', permissionSetting: 'default' },
          { id: 'g3', name: '강도있음', provider: 'antigravity', subagents: [], status: 'idle', modelSetting: 'gemini-helium', effortSetting: 'high', permissionSetting: 'default' }
        ],
        {
          antigravityModels: [
            { id: 'gemini-pro-orchestrator', name: 'gemini-pro-orchestrator', efforts: [], defaultEffort: '' },
            { id: 'gemini-helium', name: 'Helium', efforts: ['low', 'high'], defaultEffort: 'high' }
          ]
        }
      )
    )
    const metas = [...html.matchAll(/<span class="agent-meta">(.*?)<\/span><\/span><span class="status/g)].map((m) => m[1])
    expect(metas).toHaveLength(3)
    expect(metas[0]).toBe('')
    expect(metas[1]).toContain('gemini-pro-orchestrator')
    expect(metas[1]).not.toContain('기본')
    expect(metas[2]).toContain('Helium')
    expect(metas[2]).toContain('high')
    expect(html).not.toContain('>기본<')
  })

  it('서브에이전트는 모델·강도를 모르면 자리표시 없이 칩을 그리지 않는다', () => {
    const html = renderPanel(
      makeSnap([
        {
          id: 'x', name: '작업자', provider: 'codex', status: 'idle', modelSetting: '', effortSetting: '', permissionSetting: 'default',
          subagents: [
            { id: 's1', description: '모름', status: 'running' },
            { id: 's2', description: '앎', status: 'running', model: 'gpt-5.5', effort: 'high' }
          ]
        }
      ])
    )
    expect(html).not.toContain('—')
    expect(html).toContain('>gpt-5.5<')
    expect(html).toContain('>high<')
    expect(html.match(/class="chip ro/g)).toHaveLength(3) // s2의 모델·강도 + 에이전트 행의 읽기 전용 강도
  })
})
