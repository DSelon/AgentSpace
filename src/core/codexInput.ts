import path from 'node:path'
import type { Attachment } from '../shared/types'

/** Codex app-server 턴 입력(UserInput) */
export type CodexUserInput =
  | { type: 'text'; text: string; text_elements: [] }
  | { type: 'localImage'; path: string }
  | { type: 'image'; url: string }
  | { type: 'skill'; name: string; path: string }

const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp']
const EMPTY_TEXT = '첨부한 파일을 확인해 주세요.'

/**
 * 사용자 메시지를 Codex 입력 아이템으로 만든다. 디스크에 있는 이미지는 localImage(path)로,
 * 경로 없이 붙여 넣은 이미지는 data URL(image url)로 보낸다. 그 밖의 파일은 경로를 본문에 적는다.
 */
export function buildCodexInput(text: string, attachments: Attachment[]): CodexUserInput[] {
  const isImage = (a: Attachment): boolean => !!a.mime && IMAGE_TYPES.includes(a.mime) && !!(a.path || a.data)
  const images = attachments.filter(isImage)
  const files = attachments.filter((a) => !images.includes(a) && a.path)
  let body = text.trim() || EMPTY_TEXT
  if (files.length > 0) body += `\n\n첨부 파일:\n${files.map((f) => `- ${path.resolve(f.path as string)}`).join('\n')}`
  const input: CodexUserInput[] = [{ type: 'text', text: body, text_elements: [] }]
  for (const img of images) {
    if (img.path) input.push({ type: 'localImage', path: img.path })
    else input.push({ type: 'image', url: `data:${img.mime as string};base64,${img.data as string}` })
  }
  return input
}
