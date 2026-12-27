import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { stripIpcError } from '../../core/ipcError'
import { Icon } from './Icons'

const modalStack: object[] = [] // 겹쳐 열린 모달 중 맨 위 것만 Esc로 닫는다
export const modalOpen = (): boolean => modalStack.length > 0

export function Modal({ title, onClose, wide, small, className, children }: { title: string; onClose(): void; wide?: boolean; small?: boolean; className?: string; children: ReactNode }) {
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  useEffect(() => {
    const id = {}
    modalStack.push(id)
    const key = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && modalStack[modalStack.length - 1] === id) closeRef.current()
    }
    window.addEventListener('keydown', key)
    return () => {
      window.removeEventListener('keydown', key)
      modalStack.splice(modalStack.indexOf(id), 1)
    }
  }, [])
  return (
    <div className="backdrop" onMouseDown={onClose}>
      <div className={['modal', wide && 'wide', small && 'small', className].filter(Boolean).join(' ')} onMouseDown={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <strong>{title}</strong>
          <button className="icon-btn" title="닫기" aria-label="닫기" onClick={onClose}><Icon name="close" /></button>
        </div>
        {children}
      </div>
    </div>
  )
}

interface Ask { title?: string; confirmLabel?: string; danger?: boolean }
interface Dialogs {
  /** 알림(오류 포함). 닫으면 끝난다. */
  notify(message: string, title?: string): Promise<void>
  /** 확인. 확인하면 true, 취소·Esc·바깥 클릭이면 false */
  ask(message: string, opts?: Ask): Promise<boolean>
}
interface Request extends Ask { message: string; confirm: boolean; resolve(ok: boolean): void }

const DialogsContext = createContext<Dialogs | null>(null)

export function useDialogs(): Dialogs {
  const d = useContext(DialogsContext)
  if (!d) throw new Error('DialogProvider 안에서만 쓸 수 있습니다')
  return d
}

/** 앱 전체의 알림/확인 창. 여러 개가 겹치면 차례로 하나씩 보여준다. */
export function DialogProvider({ children }: { children: ReactNode }) {
  const [queue, setQueue] = useState<Request[]>([])
  const api = useRef<Dialogs>({
    notify: (message, title) => new Promise<void>((resolve) => setQueue((q) => [...q, { message: stripIpcError(message), title: title ?? '오류', confirm: false, resolve: () => resolve() }])),
    ask: (message, opts) => new Promise<boolean>((resolve) => setQueue((q) => [...q, { message, ...opts, confirm: true, resolve }]))
  })
  const cur = queue[0]
  const close = (ok: boolean): void => {
    cur.resolve(ok)
    setQueue((q) => q.slice(1))
  }
  return (
    <DialogsContext.Provider value={api.current}>
      {children}
      {cur && (
        <Modal key={queue.length + cur.message} title={cur.title ?? '확인'} small onClose={() => close(false)}>
          <p className="dialog-msg">{cur.message}</p>
          <div className="dialog-actions">
            {cur.confirm && <button autoFocus={cur.danger} onClick={() => close(false)}>취소</button>}
            <button className={cur.danger ? 'danger solid' : 'primary'} autoFocus={!cur.danger} onClick={() => close(true)}>{cur.confirmLabel ?? '확인'}</button>
          </div>
        </Modal>
      )}
    </DialogsContext.Provider>
  )
}
