import { FULL_SIZE, needsFull, scaledSize, THUMB_SIZE } from '../../../core/thumbSize'
import type { Attachment } from '../../../shared/types'

/** 이미지 한 장의 최대 크기(Claude API 제한) */
const MAX_IMAGE_BYTES = 5 * 1024 * 1024

/** 보내기 전의 첨부 하나 */
export interface Pending extends Attachment {
  key: string
  /** 이미지 썸네일(data URL) */
  preview?: string
}

/** 말풍선 축소본(480px)과, 원본이 더 크면 확대 보기용 큰 사본(1600px)을 만든다(실패하면 undefined) */
const makeThumbs = async (file: File): Promise<{ thumb: string; full?: string } | undefined> => {
  try {
    const bmp = await createImageBitmap(file)
    const render = (max: number, quality: number): string => {
      const { w, h } = scaledSize(bmp.width, bmp.height, max)
      const canvas = document.createElement('canvas')
      canvas.width = w
      canvas.height = h
      canvas.getContext('2d')?.drawImage(bmp, 0, 0, w, h)
      return canvas.toDataURL('image/webp', quality)
    }
    const out = { thumb: render(THUMB_SIZE, 0.82), full: needsFull(bmp.width, bmp.height) ? render(FULL_SIZE, 0.88) : undefined }
    bmp.close()
    return out
  } catch {
    return undefined
  }
}

const readBase64 = (file: File): Promise<string> =>
  new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result).split(',')[1] ?? '')
    r.onerror = () => reject(r.error)
    r.readAsDataURL(file)
  })

/**
 * 고르거나 끌어놓거나 붙여넣은 파일을 첨부로 만든다. 이미지는 내용을 함께 담고, 그 밖의 파일은 디스크 경로만 담는다.
 * 첨부할 수 없으면 사유를 reject로 알리고 undefined
 */
export async function toPending(f: File, reject: (reason: string) => void): Promise<Pending | undefined> {
  const path = window.api.pathForFile(f) || undefined
  const isImage = /^image\/(png|jpeg|gif|webp)$/.test(f.type)
  if (isImage && f.size > MAX_IMAGE_BYTES) {
    reject(`이미지는 5MB 이하만 첨부할 수 있습니다: ${f.name}`)
    return undefined
  }
  if (!isImage && !path) {
    reject(`디스크에 있는 파일만 첨부할 수 있습니다: ${f.name}`)
    return undefined
  }
  const key = path ?? `${f.name}:${f.size}:${f.lastModified}:${Math.random()}`
  const data = isImage ? await readBase64(f) : undefined
  const thumbs = isImage ? await makeThumbs(f) : undefined
  return { key, name: f.name || '이미지', mime: f.type || undefined, path, data, thumb: thumbs?.thumb, full: thumbs?.full, preview: data ? `data:${f.type};base64,${data}` : undefined }
}
