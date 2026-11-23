import { createContext, useContext, type CSSProperties } from 'react'
import { initials, isLatin } from '../format'

/** 에이전트 이름 -> 배지 색 프리셋 id. 서브에이전트처럼 목록에 없는 이름은 기본색 */
export type AvatarColors = Map<string, { fg?: string; bg?: string }>
export const AvatarColorContext = createContext<AvatarColors>(new Map())

/** 이름 앞 2글자 원형 배지. 라틴 문자·숫자는 .lat로 감싸 한글과 같은 크기로 맞춘다.
 *  두 글자를 한 span에 넣어 flex 항목 하나로 둔다(글자마다 따로 가운데 정렬되면 기준선이 어긋난다) */
export function Initials({ name }: { name: string }) {
  const c = useContext(AvatarColorContext).get(name)
  const style = c && { '--ini-fg': c.fg && `var(--pc-${c.fg})`, '--ini-bg': c.bg && `var(--pb-${c.bg})` }
  return (
    <span className="ini" style={style as CSSProperties | undefined}>
      <span>{Array.from(initials(name)).map((ch, i) => (isLatin(ch) ? <span key={i} className="lat">{ch}</span> : ch))}</span>
    </span>
  )
}
