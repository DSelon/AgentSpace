import { useEffect, useMemo, useState, type MouseEvent } from 'react'
import { hideIncompleteImage, splitTables } from '../../chatTable'
import { splitSkill } from '../../composerText'
import { isExternalLink, renderMarkdown } from '../../markdown'
import { Icon } from '../Icons'
import { zoomable } from '../ImageLightbox'
import { MermaidView } from '../Mermaid'

/** 글 맨 앞 스킬 문구(/work 등)만 파랗게 보이는 글 */
export function SkillText({ text }: { text: string }) {
  const { skill, rest } = splitSkill(text)
  return skill ? <><span className="skill-text">{skill}</span>{rest}</> : <>{text}</>
}

/** 답변 속 마크다운 이미지 한 장. 프로젝트 안 파일만 읽히고, 읽기 실패·차단이면 alt를 점선 박스로 보인다 */
function ChatImage({ src, alt, onLoad, onZoom }: { src: string; alt: string; onLoad?: () => void; onZoom(src: string, alt: string): void }) {
  const [url, setUrl] = useState<string | null>()
  useEffect(() => {
    let alive = true
    setUrl(undefined)
    void window.api.readChatImage(src).then((u) => alive && setUrl(u ?? null))
    return () => { alive = false }
  }, [src])
  if (url === null) return <span className="img-blocked" title={src}><Icon name="image" size={12} />{alt || src}</span>
  if (url === undefined) return <span className="chat-image loading" aria-hidden="true" />
  return <img {...zoomable((s) => onZoom(s, alt), url)} className="chat-image zoomable-img" aria-label={alt || '사진'} src={url} alt={alt} onLoad={onLoad} onError={() => setUrl(null)} />
}

/** assistant 본문: 표 구간은 표로, 닫힌 mermaid 블록은 다이어그램으로, ![alt](경로)는 이미지로, 나머지는 평문 그대로 */
export function AssistantText({ text, dark, streaming, onImageLoad, onZoom }: { text: string; dark: boolean; streaming?: boolean; onImageLoad?: () => void; onZoom(src: string, alt: string): void }) {
  const segs = useMemo(() => splitTables(streaming ? hideIncompleteImage(text) : text).map((s) => (s.type === 'table' ? { ...s, html: renderMarkdown(s.text) } : s)), [text, streaming])
  const onClick = (e: MouseEvent<HTMLDivElement>): void => {
    const a = (e.target as HTMLElement).closest('a')
    if (!a) return
    e.preventDefault()
    const href = a.getAttribute('href') ?? ''
    if (isExternalLink(href)) void window.api.openExternal(href)
  }
  return (
    <>
      {segs.map((s, k) => s.type === 'mermaid'
        ? <MermaidView key={k} code={s.text} dark={dark} />
        : s.type === 'image'
        ? <ChatImage key={k} src={s.text} alt={s.alt ?? ''} onLoad={onImageLoad} onZoom={onZoom} />
        : 'html' in s
        ? <div key={k} className="md msg-table" onClick={onClick} dangerouslySetInnerHTML={{ __html: s.html }} />
        : <span key={k}>{s.text}</span>)}
    </>
  )
}
