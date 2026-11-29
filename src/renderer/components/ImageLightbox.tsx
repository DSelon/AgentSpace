import { useEffect, useRef, type KeyboardEvent } from 'react'
import { closesOnBackdrop, opensOnKey } from '../../core/imageLightbox'
import { Icon } from './Icons'
import { ImageViewer } from './ImageViewer'

/** 대화 사진을 클릭했을 때 여는 접근성 속성(클릭 가능한 이미지에 펼쳐 쓴다) */
export function zoomable(onOpen: (src: string) => void, src: string): { role: 'button'; tabIndex: 0; className: string; onClick(e: { stopPropagation(): void }): void; onKeyDown(e: KeyboardEvent): void } {
  return {
    role: 'button',
    tabIndex: 0,
    className: 'zoomable-img',
    onClick: (e) => { e.stopPropagation(); onOpen(src) },
    onKeyDown: (e) => {
      if (!opensOnKey(e.key)) return
      e.preventDefault()
      onOpen(src)
    }
  }
}

/** 화면을 덮는 사진 확대 보기. Esc·바깥 클릭·닫기 버튼으로 닫는다. */
export function ImageLightbox({ src, alt, onClose }: { src: string; alt: string; onClose(): void }) {
  const pressed = useRef(false)
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  return (
    <div
      className="backdrop"
      onPointerDown={(e) => { pressed.current = e.target === e.currentTarget }}
      onClick={(e) => { if (closesOnBackdrop(pressed.current, e.target, e.currentTarget)) onClose() }}
    >
      <div className="lightbox" role="dialog" aria-label="사진 크게 보기">
        <ImageViewer src={src} alt={alt} onError={onClose} />
        <button className="icon-btn lightbox-close" title="닫기" aria-label="닫기" autoFocus onClick={onClose}><Icon name="close" size={14} /></button>
      </div>
    </div>
  )
}
