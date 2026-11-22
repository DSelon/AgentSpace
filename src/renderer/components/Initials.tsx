import { initials } from '../format'

/** 이름 앞 2글자 원형 배지 */
export function Initials({ name }: { name: string }) {
  return <span className="ini">{initials(name)}</span>
}
