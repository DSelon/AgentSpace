import type { ChatItem } from '../../../shared/types'
import { zoomSrc } from '../../../core/thumbSize'
import { formatWhen } from '../../format'
import { Icon } from '../Icons'
import { zoomable } from '../ImageLightbox'
import { ProviderMark } from '../Initials'
import { AssistantText, SkillText } from './MessageText'
import { ToolItem } from './ToolItem'

/** 대화 한 줄: 말풍선(사용자·에이전트·다른 에이전트), 도구 호출, 시스템 안내 */
export function MessageItem({ item, dark, onImageLoad, onZoom }: { item: ChatItem; dark: boolean; onImageLoad(): void; onZoom(src: string, alt: string): void }) {
  const bubble = (
    <div className={`msg ${item.kind}`}>
      {item.kind === 'tool' ? (
        <ToolItem item={item} onImageLoad={onImageLoad} onZoom={onZoom} />
      ) : (
        <>
          {item.kind === 'peer' && <span className="peer-from" title={item.fromProvider ? '다른 에이전트가 보낸 메시지' : 'SendMessage로 받은 메시지'}>{item.fromProvider && <ProviderMark provider={item.fromProvider} size={12} />}{item.from ?? '알 수 없음'}</span>}
          {item.images && (
            <span className="msg-images">
              {item.images.map((src, k) => <img key={k} {...zoomable((s) => onZoom(s, '첨부 이미지'), zoomSrc(item.images ?? [], item.fullImages, k))} aria-label="첨부 이미지" src={src} alt="첨부 이미지" onLoad={onImageLoad} />)}
            </span>
          )}
          {item.kind === 'assistant' || item.kind === 'peer' ? <AssistantText text={item.text} dark={dark} onImageLoad={onImageLoad} onZoom={onZoom} /> : item.kind === 'user' ? <SkillText text={item.text} /> : item.text}
          {item.files && (
            <span className="msg-files">
              {item.files.map((n, k) => (
                <span key={k} className="file-chip"><Icon name="file" size={11} /><span className="ellipsis">{n}</span></span>
              ))}
            </span>
          )}
        </>
      )}
    </div>
  )
  // 전송 시각은 말풍선 바깥 아래에 둔다(사용자는 왼쪽, 에이전트·받은 메시지는 오른쪽)
  return item.kind === 'user' || item.kind === 'assistant' || item.kind === 'peer' ? (
    <div className={`msg-row ${item.kind}`}>
      {bubble}
      <time className="msg-time" title={new Date(item.ts).toLocaleString()}>{formatWhen(item.ts)}</time>
    </div>
  ) : bubble
}
