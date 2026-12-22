import path from 'node:path'
import { pathToFileURL } from 'node:url'
import type { Attachment } from '../shared/types'

/** ACP 턴 입력(ContentBlock) */
export type AcpContentBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: string }
  | { type: 'resource_link'; uri: string; name: string; mimeType?: string }

const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp']
const EMPTY_TEXT = '첨부한 파일을 확인해 주세요.'

/**
 * 사용자 메시지를 ACP 프롬프트 블록으로 만든다. 이미지는 base64 데이터(디스크 파일이면 data가 없어 경로 링크)로,
 * 그 밖의 파일은 경로 링크(resource_link)로 보낸다. 본문이 비어 있으면 첨부 확인 문구를 쓴다.
 */
export function buildAcpPrompt(text: string, attachments: Attachment[]): AcpContentBlock[] {
  const blocks: AcpContentBlock[] = [{ type: 'text', text: text.trim() || EMPTY_TEXT }]
  for (const a of attachments) {
    if (a.mime && IMAGE_TYPES.includes(a.mime) && a.data) blocks.push({ type: 'image', data: a.data, mimeType: a.mime })
    else if (a.path) blocks.push({ type: 'resource_link', uri: pathToFileURL(path.resolve(a.path)).href, name: a.name, ...(a.mime ? { mimeType: a.mime } : {}) })
  }
  return blocks
}
