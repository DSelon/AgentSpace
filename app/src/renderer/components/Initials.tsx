import { createContext, useContext, type CSSProperties } from 'react'
import type { Actor, Provider } from '../../shared/types'
import { avatarLook, initials, isLatin, type AvatarAgent } from '../avatar'
import { ProviderIcon } from './Icons'

/** 현재 프로젝트의 에이전트들. 로그·파일처럼 기록만 아는 곳에서 배지 색과 제공자를 찾는다(찾는 규칙은 avatarLook) */
export const AvatarColorContext = createContext<AvatarAgent[]>([])

/** 이름 앞 2글자 원형 배지. colors를 주면 그 색을, colorOf를 주면 그 작업 주체의 색을 쓴다(저장된 기록의 서브에이전트는 부모 색).
 *  라틴 문자·숫자는 .lat로 감싸 한글과 같은 크기로 맞춘다.
 *  두 글자를 한 span에 넣어 flex 항목 하나로 둔다(글자마다 따로 가운데 정렬되면 기준선이 어긋난다) */
export function Initials({ name, colors, colorOf }: { name: string; colors?: { fg?: string; bg?: string }; colorOf?: Actor }) {
  const agents = useContext(AvatarColorContext)
  const c = colors ?? (colorOf && avatarLook(agents, colorOf))
  const style = c && { '--ini-fg': c.fg && `var(--pc-${c.fg})`, '--ini-bg': c.bg && `var(--pb-${c.bg})` }
  return (
    <span className="ini" style={style as CSSProperties | undefined}>
      <span>{Array.from(initials(name)).map((ch, i) => (isLatin(ch) ? <span key={i} className="lat">{ch}</span> : ch))}</span>
    </span>
  )
}

/**
 * 에이전트 이름 앞에 붙이는 제공자 아이콘. provider를 알면 그것을, 기록만 알면(로그·파일 표시) 현재 에이전트 목록에서 찾는다.
 * 지워진 에이전트처럼 어디서도 찾을 수 없으면 아무것도 그리지 않는다(과거 기록이 깨지지 않는다).
 * 서브에이전트의 기록(또는 부모의 provider)을 넘기면 부모의 아이콘이 된다.
 */
export function ProviderMark({ actor, provider, size = 12, tint = true }: { actor?: Actor; provider?: Provider; size?: number; tint?: boolean }) {
  const agents = useContext(AvatarColorContext)
  const p = provider ?? (actor && avatarLook(agents, actor).provider)
  return p ? <ProviderIcon provider={p} size={size} tint={tint} className="name-icon" /> : null
}
