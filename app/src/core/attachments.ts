import path from 'node:path'
import type { Attachment } from '../shared/types'

export type ContentBlock = { type: 'text'; text: string } | { type: 'image'; source: { type: 'base64'; media_type: string; data: string } }

/** 세 AI에 이미지로 보내는 형식. 그 밖의 첨부는 파일 경로로 보낸다 */
export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp']
/** 첨부만 보냈을 때의 본문 */
export const EMPTY_TEXT = '첨부한 파일을 확인해 주세요.'

/**
 * 사용자 메시지를 SDK 메시지 content로 만든다. 이미지(data 있음)는 이미지 블록으로,
 * 그 밖의 디스크 파일은 경로를 본문에 적고 그 폴더를 읽기 허용 목록(dirs)에 넣는다.
 */
export function buildContent(text: string, attachments: Attachment[]): { content: ContentBlock[]; dirs: string[] } {
  const images = attachments.filter((a) => a.data && a.mime && IMAGE_TYPES.includes(a.mime))
  const files = attachments.filter((a) => !images.includes(a) && a.path)
  let body = text.trim() || EMPTY_TEXT
  if (files.length > 0) body += `\n\n첨부 파일(Read 도구로 읽을 수 있음):\n${files.map((f) => `- ${f.path}`).join('\n')}`
  const content: ContentBlock[] = [{ type: 'text', text: body }]
  for (const img of images) content.push({ type: 'image', source: { type: 'base64', media_type: img.mime as string, data: img.data as string } })
  return { content, dirs: [...new Set(files.map((f) => path.dirname(f.path as string)))] }
}
