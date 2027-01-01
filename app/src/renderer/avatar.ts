import { sameAgent } from '../core/actor'
import { AVATAR_COLORS, type Actor, type AgentMeta, type Provider } from '../shared/types'

/** 이름 앞 2글자(코드포인트 기준). 첫 글자는 대문자로(한글 등은 그대로) */
export function initials(name: string): string {
  const [first = '', second = ''] = Array.from(name.trim())
  return first.toUpperCase() + second
}

/** 배지에서 한글과 같은 높이로 키울 글자: 라틴 문자·숫자(Segoe UI로 그려져 맑은 고딕 한글보다 작다) */
export function isLatin(ch: string): boolean {
  return /^[\p{Script=Latin}0-9]$/u.test(ch)
}

/** 배지 색 한 줄(글자색·배경색)에서 선택 표시할 견본: 프리셋이면 그 id, 미지정이거나 프리셋에 없으면(배지가 기본색으로 보임) 'default' */
export function pickedSwatch(value: string | undefined): (typeof AVATAR_COLORS)[number] | 'default' {
  return AVATAR_COLORS.find((c) => c === value) ?? 'default'
}

/** 초상화 색·아이콘을 찾는 데 필요한 에이전트 정보 */
export type AvatarAgent = Pick<AgentMeta, 'id' | 'name' | 'provider' | 'avatarFg' | 'avatarBg'>

/**
 * 기록의 작업 주체(서브에이전트는 부모)에 해당하는 초상화 색과 제공자.
 * id가 있으면 id로만 찾는다(목록에 없으면 삭제된 에이전트: 같은 이름의 다른 에이전트 것을 빌리지 않는다).
 * id가 없으면 이름으로 찾되, 같은 이름의 에이전트들이 서로 다른 값은 알 수 없으므로 비운다.
 */
export function avatarLook(agents: AvatarAgent[], actor: Actor): { fg?: string; bg?: string; provider?: Provider } {
  const found = agents.filter((a) => sameAgent({ agentName: a.name, agentId: a.id }, actor))
  const first = found[0]
  if (!first) return {}
  const sameColors = found.every((a) => a.avatarFg === first.avatarFg && a.avatarBg === first.avatarBg)
  return {
    ...(sameColors ? { fg: first.avatarFg, bg: first.avatarBg } : {}),
    ...(found.every((a) => a.provider === first.provider) ? { provider: first.provider } : {})
  }
}
