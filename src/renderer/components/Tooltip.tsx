import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { Provider } from '../../shared/types'
import { ProviderIcon } from './Icons'

export interface TipLine {
  /** 굵게 보이는 줄(이름 등) */
  title: string
  /** 제목(에이전트 이름) 왼쪽에 보일 제공자 아이콘 */
  provider?: Provider
  /** 보조 줄(동작, 시각 등) */
  sub?: string
}

/** 마우스를 올리면 줄별로 (굵은 제목 + 보조 줄)을 보여주는 툴팁. 기본 title 대신 쓴다. */
export function Tip({ lines, className, children }: { lines: TipLine[]; className?: string; children: ReactNode }) {
  const [rect, setRect] = useState<DOMRect>()
  const tipRef = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ left: number; top: number }>()

  useLayoutEffect(() => {
    const el = tipRef.current
    if (!rect || !el) return setPos(undefined)
    const left = Math.max(4, Math.min(rect.right - el.offsetWidth, window.innerWidth - el.offsetWidth - 4))
    const below = rect.bottom + 4
    const top = below + el.offsetHeight > window.innerHeight - 4 ? Math.max(4, rect.top - el.offsetHeight - 4) : below
    setPos({ left, top })
  }, [rect])

  return (
    // title="": 바깥 요소의 기본 title 툴팁이 같이 뜨지 않게 한다
    <span className={className} title="" onMouseEnter={(e) => lines.length > 0 && setRect(e.currentTarget.getBoundingClientRect())} onMouseLeave={() => setRect(undefined)}>
      {children}
      {rect && (
        <div ref={tipRef} className="tooltip" style={pos ?? { left: 0, top: 0, visibility: 'hidden' }}>
          {lines.map((l, i) => (
            <div key={i} className="tip-line">
              <b>{l.provider && <ProviderIcon provider={l.provider} size={12} tint className="name-icon" />}{l.title}</b>
              {l.sub && <span>{l.sub}</span>}
            </div>
          ))}
        </div>
      )}
    </span>
  )
}
