import { createElement, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { AgentMeta, FileMark } from '../../../shared/types'
import { AvatarColorContext } from '../Initials'
import { LastCell, WorkCell } from './MarkCells'

const agent = (id: string, over: Partial<AgentMeta> = {}): AgentMeta => ({ id, name: '메인', provider: 'claude', subagents: [], status: 'idle', approvals: [], questions: [], modelSetting: '', effortSetting: '', permissionSetting: 'default', ...over } as AgentMeta)
const agents = [agent('red', { avatarFg: 'red', avatarBg: 'red' }), agent('plain')]
const render = (el: ReactElement): string => renderToStaticMarkup(createElement(AvatarColorContext.Provider, { value: agents }, el))
const last = (mark: Partial<FileMark>): string => render(createElement(LastCell, { mark: { workers: [], lasts: [], lastBy: '메인', lastAt: 1, ...mark }, now: 1, agents }))

describe('파일 디렉토리의 초상화 색', () => {
  it('이름이 같아도 기록의 id에 해당하는 색을 쓴다', () => {
    expect(last({ lastById: 'red' })).toContain('--ini-fg:var(--pc-red)')
    expect(last({ lastById: 'plain' })).not.toContain('--ini-fg')
    const work = render(createElement(WorkCell, { rel: 'a', agents, workers: [{ agentName: '메인', agentId: 'plain' }], lasts: [{ agentName: '메인', agentId: 'red', at: 1, rel: 'a' }] }))
    expect(work.match(/--ini-fg:var\(--pc-red\)/g)).toHaveLength(1)
    expect(work.match(/worker-avatar (working|last)/g)).toEqual(['worker-avatar working', 'worker-avatar last'])
  })

  it('서브만 목록에서 지워졌으면 부모 색을 유지한 채 살짝 흐리게, 에이전트가 지워졌을 때만 흐린 기본색', () => {
    const sub = last({ lastById: 'red', lastSub: 'Explore' })
    expect(sub).toContain('worker-avatar solid sub-gone')
    expect(sub).toContain('--ini-fg:var(--pc-red)')
    const gone = last({ lastById: 'deleted' })
    expect(gone).toContain('worker-avatar solid gone')
    expect(gone).not.toContain('--ini-fg')
    expect(last({ lastById: 'red' })).toContain('"worker-avatar solid"')
  })
})

describe('에이전트 이름이 외부가 아닌 기록 이름과 겹칠 때', () => {
  it('id 없는 알 수 없음 기록은 같은 이름 에이전트의 것이 아니다', () => {
    const named = [agent('u', { name: '알 수 없음', avatarFg: 'red', avatarBg: 'red' })]
    const html = renderToStaticMarkup(createElement(AvatarColorContext.Provider, { value: named }, createElement(LastCell, { mark: { workers: [], lasts: [], lastBy: '알 수 없음', lastAt: 1 }, now: 1, agents: named })))
    expect(html).toContain('worker-avatar solid gone')
    expect(html).not.toContain('--ini-fg')
  })
})
