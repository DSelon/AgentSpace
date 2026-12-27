import { useEffect, useMemo, useState } from 'react'
import { formatInput, toolDiff } from '../../../core/toolDetail'
import type { ChatItem } from '../../../shared/types'
import { Icon } from '../Icons'
import { zoomable } from '../ImageLightbox'

/** 도구 호출: 평소엔 1줄, 클릭하면 입력 전체(또는 diff)를 펼친다 */
export function ToolItem({ item, onImageLoad, onZoom }: { item: ChatItem; onImageLoad?: () => void; onZoom(src: string, alt: string): void }) {
  const [open, setOpen] = useState(false)
  const input = item.tool === 'ImageGeneration' && typeof item.input === 'object' && item.input !== null ? (item.input as { savedPath?: unknown; failure?: unknown }) : undefined
  const savedPath = typeof input?.savedPath === 'string' ? input.savedPath : undefined
  const failed = !!input?.failure
  const [image, setImage] = useState<string>()
  useEffect(() => {
    setImage(undefined)
    if (savedPath) void window.api.readGeneratedImage(savedPath).then(setImage)
  }, [savedPath])
  const diff = useMemo(() => (open ? toolDiff(item.tool, item.input) : undefined), [open, item.tool, item.input])
  const json = open && !diff ? formatInput(item.input) || item.text : ''
  return (
    <>
      <button className="tool-head" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <Icon name="chevron" size={11} className={open ? 'tool-caret open' : 'tool-caret'} />
        <span className="tool-name">{item.tool}</span>
        <span className={failed ? 'tool-summary tool-fail ellipsis' : 'tool-summary ellipsis'}>{item.text}</span>
      </button>
      {image && <img {...zoomable((s) => onZoom(s, item.text), image)} className="tool-image zoomable-img" aria-label={item.text} src={image} alt={item.text} onLoad={onImageLoad} />}
      {diff && (
        <div className="tool-diff">
          {diff.map((l, k) => <div key={k} className={`diff-line ${l.type}`}><span className="diff-sign">{l.type === 'add' ? '+' : l.type === 'del' ? '−' : ' '}</span>{l.text || ' '}</div>)}
        </div>
      )}
      {open && !diff && <pre className="tool-json">{json}</pre>}
    </>
  )
}
