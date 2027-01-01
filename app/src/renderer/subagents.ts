import type { AgentMeta, SubagentMeta } from '../shared/types'

/** 서브에이전트를 부모 아래에 이어 붙인 순서(깊이 우선)와 깊이. 부모를 모르는(목록에 없는) 것은 최상위로 본다 */
export function subagentTree(list: SubagentMeta[]): { sub: SubagentMeta; depth: number }[] {
  const ids = new Set(list.map((s) => s.id))
  const out: { sub: SubagentMeta; depth: number }[] = []
  const seen = new Set<string>()
  const walk = (parent: string | undefined, depth: number): void => {
    for (const sub of list) {
      const isChild = parent === undefined ? !sub.parentId || !ids.has(sub.parentId) : sub.parentId === parent
      if (!isChild || seen.has(sub.id)) continue
      seen.add(sub.id)
      out.push({ sub, depth })
      walk(sub.id, depth + 1)
    }
  }
  walk(undefined, 0)
  return out
}

/** 서브에이전트 표시 이름: subagent_type 우선, 없으면 설명. 목록과 대화 탭이 같은 규칙을 쓴다. */
export function subagentName(s: Pick<SubagentMeta, 'type' | 'description'>): string {
  return s.type || s.description || '서브에이전트'
}

/** 서브에이전트를 대화 탭용 AgentMeta로. 초상화 색은 부모(최상위) 에이전트를 따른다 */
export function subAsAgent(s: SubagentMeta, parent: AgentMeta): AgentMeta & { parent: string } {
  return {
    id: s.id,
    parent: parent.id,
    name: subagentName(s),
    provider: s.provider ?? parent.provider,
    subagents: [],
    status: s.status === 'running' ? 'running' : s.status === 'failed' ? 'error' : 'idle',
    modelSetting: '',
    effortSetting: '',
    permissionSetting: '',
    avatarFg: parent.avatarFg,
    avatarBg: parent.avatarBg
  }
}

/** 트리 표시용: 이 행(i) 아래에서 깊이 level의 다음 형제가 이어지는지(연결선을 계속 그릴지) */
export function hasLaterSibling(rows: { depth: number }[], i: number, level: number): boolean {
  for (let j = i + 1; j < rows.length; j++) {
    if (rows[j].depth < level) return false
    if (rows[j].depth === level) return true
  }
  return false
}
