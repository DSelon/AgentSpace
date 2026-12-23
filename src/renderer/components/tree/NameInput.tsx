import { useEffect, useRef } from 'react'

/** 트리 안에서 이름을 입력하는 칸. Enter 확정, Esc·바깥 클릭 취소 */
export function NameInput({ initial, isDir, onSubmit, onCancel }: { initial: string; isDir: boolean; onSubmit(name: string): void; onCancel(): void }) {
  const ref = useRef<HTMLInputElement>(null)
  const done = useRef(false)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    el.focus()
    const dot = isDir ? -1 : initial.lastIndexOf('.')
    el.setSelectionRange(0, dot > 0 ? dot : initial.length)
  }, [initial, isDir])
  const finish = (fn: () => void): void => {
    if (done.current) return
    done.current = true
    fn()
  }
  return (
    <input
      ref={ref}
      className="tree-input"
      defaultValue={initial}
      spellCheck={false}
      onClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.key === 'Enter') finish(() => onSubmit(e.currentTarget.value))
        else if (e.key === 'Escape') finish(onCancel)
      }}
      onBlur={() => finish(onCancel)}
    />
  )
}
