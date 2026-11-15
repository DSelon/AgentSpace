import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'

/** 기준 요소 아래에 뜨는 팝오버. 바깥을 누르거나 Esc를 누르면 닫힌다. 화면 밖으로 나가면 안쪽으로 당긴다. */
export function Popover({ anchor, onClose, className, children }: { anchor: DOMRect; onClose(): void; className?: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState({ left: anchor.left, top: anchor.bottom + 4 })

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const left = Math.max(4, Math.min(anchor.left, window.innerWidth - el.offsetWidth - 4))
    const below = anchor.bottom + 4
    const top = below + el.offsetHeight > window.innerHeight - 4 ? Math.max(4, anchor.top - el.offsetHeight - 4) : below
    setPos({ left, top })
  }, [anchor])

  useEffect(() => {
    const down = (e: MouseEvent): void => {
      if (!ref.current?.contains(e.target as Node)) onClose()
    }
    const key = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('mousedown', down)
    window.addEventListener('keydown', key)
    return () => {
      window.removeEventListener('mousedown', down)
      window.removeEventListener('keydown', key)
    }
  }, [onClose])

  return (
    <div ref={ref} className={className ? `popover ${className}` : 'popover'} style={pos}>
      {children}
    </div>
  )
}
