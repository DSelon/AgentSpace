import { createContext, useContext, type CSSProperties } from 'react'
import { initials } from '../format'

/** 에이전트 이름 -> 배지 색 프리셋 id. 서브에이전트처럼 목록에 없는 이름은 기본색 */
export type AvatarColors = Map<string, { fg?: string; bg?: string }>
export const AvatarColorContext = createContext<AvatarColors>(new Map())

/** 이름 앞 2글자 원형 배지 */
export function Initials({ name }: { name: string }) {
  const c = useContext(AvatarColorContext).get(name)
  const style = c && { '--ini-fg': c.fg && `var(--pc-${c.fg})`, '--ini-bg': c.bg && `var(--pb-${c.bg})` }
  return <span className="ini" style={style as CSSProperties | undefined}>{initials(name)}</span>
}
