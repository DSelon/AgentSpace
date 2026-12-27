import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { modalOpen } from './Dialogs'

/**
 * 기준 요소 아래에 뜨는 팝오버. 바깥을 누르거나 Esc를 누르면 닫힌다.
 * 여는 버튼(data-pop-trigger)을 누르는 것은 바깥으로 치지 않는다: 버튼의 클릭이 열림/닫힘을 직접 토글한다(안 그러면 닫았다가 바로 다시 열린다).
 * 위에 모달(확인 창 등)이 떠 있으면 모달 쪽 클릭과 Esc는 모달 몫이라 팝오버를 닫지 않는다.
 * 화면 밖으로 나가면 안쪽으로 당긴다. */
export function Popover({ anchor, onClose, className, children }: { anchor: DOMRect; onClose(): void; className?: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  const [pos, setPos] = useState({ left: anchor.left, top: anchor.bottom + 4 })

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const left = Math.max(4, Math.min(anchor.left, window.innerWidth - el.offsetWidth - 4))
    const below = anchor.bottom + 4
    const top = below + el.offsetHeight > window.innerHeight - 4 ? Math.max(4, anchor.top - el.offsetHeight - 4) : below
    setPos({ left, top })
  }, [anchor])

  // 리스너는 열릴 때 한 번만 단다: 나중에 뜬 모달의 Esc 리스너보다 먼저 불려야 모달이 아직 열려 있는 것을 본다.
  useEffect(() => {
    const down = (e: MouseEvent): void => {
      const target = e.target as Element
      if (!ref.current?.contains(target) && !target.closest?.('[data-pop-trigger], .backdrop')) closeRef.current()
    }
    const key = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && !modalOpen()) closeRef.current()
    }
    window.addEventListener('mousedown', down)
    window.addEventListener('keydown', key)
    return () => {
      window.removeEventListener('mousedown', down)
      window.removeEventListener('keydown', key)
    }
  }, [])

  return (
    <div ref={ref} className={className ? `popover ${className}` : 'popover'} style={pos}>
      {children}
    </div>
  )
}
