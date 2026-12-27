import { createContext, useContext, type CSSProperties } from 'react'
import type { Provider } from '../../shared/types'
import { initials, isLatin } from '../format'
import { ProviderIcon } from './Icons'

/** 에이전트 이름 -> 배지 색 프리셋 id와 제공자. 로그·파일처럼 이름만 아는 곳에서 쓴다. 목록에 없는 이름은 기본색·아이콘 없음 */
export type AvatarColors = Map<string, { fg?: string; bg?: string; provider?: Provider }>
export const AvatarColorContext = createContext<AvatarColors>(new Map())

/** 이름 앞 2글자 원형 배지. colors를 주면 이름 대신 그 색을, colorOf를 주면 그 이름의 색을 쓴다(저장된 기록의 서브에이전트는 부모 이름으로 부모 색).
 *  라틴 문자·숫자는 .lat로 감싸 한글과 같은 크기로 맞춘다.
 *  두 글자를 한 span에 넣어 flex 항목 하나로 둔다(글자마다 따로 가운데 정렬되면 기준선이 어긋난다) */
export function Initials({ name, colors, colorOf }: { name: string; colors?: { fg?: string; bg?: string }; colorOf?: string }) {
  const byName = useContext(AvatarColorContext).get(colorOf ?? name)
  const c = colors ?? byName
  const style = c && { '--ini-fg': c.fg && `var(--pc-${c.fg})`, '--ini-bg': c.bg && `var(--pb-${c.bg})` }
  return (
    <span className="ini" style={style as CSSProperties | undefined}>
      <span>{Array.from(initials(name)).map((ch, i) => (isLatin(ch) ? <span key={i} className="lat">{ch}</span> : ch))}</span>
    </span>
  )
}

/**
 * 에이전트 이름 앞에 붙이는 제공자 아이콘. provider를 알면 그것을, 이름만 알면(로그·파일 표시) 현재 에이전트 목록에서 이름으로 찾는다.
 * 지워진 에이전트처럼 어디서도 찾을 수 없으면 아무것도 그리지 않는다(과거 기록이 깨지지 않는다).
 * 서브에이전트는 부모 에이전트의 이름(또는 provider)을 넘기면 부모의 아이콘이 된다.
 */
export function ProviderMark({ name, provider, size = 12, tint = true }: { name?: string; provider?: Provider; size?: number; tint?: boolean }) {
  const known = useContext(AvatarColorContext)
  const p = provider ?? (name === undefined ? undefined : known.get(name)?.provider)
  return p ? <ProviderIcon provider={p} size={size} tint={tint} className="name-icon" /> : null
}
