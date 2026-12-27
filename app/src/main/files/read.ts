import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { fileLinkCandidates, resolveImageRel, resolveInside, toProjectRel } from '../../core/paths'
import type { FileReadResult } from '../../shared/types'
import { assertRealInside } from './realPath'

const MAX_READ_BYTES = 2 * 1024 * 1024
const MAX_IMAGE_BYTES = 8 * 1024 * 1024
const MAX_GENERATED_IMAGE_BYTES = 20 * 1024 * 1024
const MAX_LINK_TARGETS = 500
const MAX_LINK_LENGTH = 1024
const IMAGE_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.bmp': 'image/bmp'
}

export async function read(project: string, rel: string): Promise<FileReadResult> {
  try {
    const abs = resolveInside(project, rel)
    await assertRealInside(project, abs)
    const stat = await fs.promises.stat(abs)
    if (!stat.isFile()) return { ok: false, reason: 'error', message: '파일이 아닙니다.' }
    if (stat.size > MAX_READ_BYTES) {
      return { ok: false, reason: 'too_large', message: `파일이 너무 큽니다(${Math.ceil(stat.size / 1024)}KB, 최대 ${MAX_READ_BYTES / 1024}KB).` }
    }
    const buf = await fs.promises.readFile(abs)
    if (buf.subarray(0, 8000).includes(0)) return { ok: false, reason: 'binary', message: '바이너리 파일은 열 수 없습니다.' }
    return { ok: true, content: buf.toString('utf-8') }
  } catch (e) {
    return { ok: false, reason: 'error', message: (e as Error).message }
  }
}

/** 파일의 디스크 용량(바이트). 프로젝트 밖(심볼릭 링크 포함)이거나 파일이 아니거나 조회에 실패하면 undefined */
export async function fileSize(project: string, rel: string): Promise<number | undefined> {
  try {
    const abs = resolveInside(project, rel)
    await assertRealInside(project, abs)
    const stat = await fs.promises.stat(abs)
    return stat.isFile() ? stat.size : undefined
  } catch {
    return undefined
  }
}

/** 미디어로 보여 줄 파일의 실제 경로. 프로젝트 밖(심볼릭 링크 포함)이거나 파일이 아니면 던진다 */
export async function mediaPath(project: string, rel: string): Promise<string> {
  const abs = resolveInside(project, rel)
  await assertRealInside(project, abs)
  if (!(await fs.promises.stat(abs)).isFile()) throw new Error('파일이 아닙니다.')
  return abs
}

/** 마크다운 미리보기의 상대 경로 이미지. 프로젝트 안의 이미지 파일만 data URL로 돌려준다. */
export async function readImage(project: string, mdRel: string, src: string): Promise<string | undefined> {
  try {
    const rel = resolveImageRel(mdRel, src)
    const mime = rel === undefined ? undefined : IMAGE_MIME[path.extname(rel).toLowerCase()]
    if (rel === undefined || !mime) return undefined
    const abs = resolveInside(project, rel)
    await assertRealInside(project, abs)
    const stat = await fs.promises.stat(abs)
    if (!stat.isFile() || stat.size > MAX_IMAGE_BYTES) return undefined
    const data = await fs.promises.readFile(abs)
    return `data:${mime};base64,${data.toString('base64')}`
  } catch {
    return undefined
  }
}

/**
 * 대화 답변의 마크다운 이미지 경로(절대 경로, 프로젝트 상대 경로, file://)를 data URL로. 심볼릭 링크를 풀어도 프로젝트 안인 이미지 파일(SVG 포함)만 읽는다.
 * 프로젝트 밖·없는 파일·큰 파일은 undefined. SVG는 <img>로만 쓰도록 data URL로 돌려준다.
 */
export async function readChatImage(project: string, src: string): Promise<string | undefined> {
  if (typeof src !== 'string' || src === '' || src.length > MAX_LINK_LENGTH) return undefined
  const candidates = (): string[] => {
    if (/^file:/i.test(src)) {
      try {
        const host = new URL(src).hostname
        if (host !== '' && host !== 'localhost') return []
        return [fileURLToPath(src)]
      } catch {
        return []
      }
    }
    if (/^[a-z][a-z0-9+.-]{2,}:/i.test(src) || src.startsWith('//') || src.startsWith('\\')) return []
    const noQuery = src.split(/[?#]/)[0]
    let decoded = src
    try {
      decoded = decodeURIComponent(src)
    } catch {
      /* 디코딩할 수 없으면 그대로 */
    }
    return [...new Set([src, decoded, noQuery])]
  }
  for (const c of candidates()) {
    try {
      if (/^[\\/]{2}/.test(c)) continue
      const abs = path.isAbsolute(c) ? path.resolve(c) : path.resolve(project, c)
      if (/^[\\/]{2}/.test(abs)) continue
      const mime = IMAGE_MIME[path.extname(abs).toLowerCase()]
      if (!mime) continue
      await assertRealInside(project, abs)
      const stat = await fs.promises.stat(abs)
      if (!stat.isFile() || stat.size > MAX_IMAGE_BYTES) continue
      return `data:${mime};base64,${(await fs.promises.readFile(abs)).toString('base64')}`
    } catch {
      /* 다음 후보 */
    }
  }
  return undefined
}

/** 절대 경로 이미지 파일 한 개를 data URL로(프로젝트 밖도 가능). 호출하는 쪽이 이 경로를 읽어도 되는지 먼저 확인해야 한다 */
export async function readImageFile(abs: string, maxBytes = MAX_GENERATED_IMAGE_BYTES): Promise<string | undefined> {
  try {
    const mime = IMAGE_MIME[path.extname(abs).toLowerCase()]
    if (!path.isAbsolute(abs) || !mime || mime === 'image/svg+xml') return undefined
    const stat = await fs.promises.stat(abs)
    if (!stat.isFile() || stat.size > maxBytes) return undefined
    return `data:${mime};base64,${(await fs.promises.readFile(abs)).toString('base64')}`
  } catch {
    return undefined
  }
}

/**
 * 마크다운 본문의 경로들 중 프로젝트 안에 실제로 있는 파일을 프로젝트 상대 경로('/' 구분)로. 아니면 undefined.
 * 앞의 MAX_LINK_TARGETS개만 확인하고, MAX_LINK_LENGTH자를 넘는 경로는 확인하지 않는다.
 */
export async function resolveFileLinks(project: string, mdRel: string, targets: string[]): Promise<(string | undefined)[]> {
  const realRoot = await fs.promises.realpath(project)
  const resolveOne = async (target: string): Promise<string | undefined> => {
    if (typeof target !== 'string' || target.length > MAX_LINK_LENGTH) return undefined
    for (const rel of fileLinkCandidates(mdRel, target)) {
      try {
        const abs = resolveInside(project, rel)
        await assertRealInside(project, abs)
        if (!(await fs.promises.stat(abs)).isFile()) continue
        // 대소문자만 다른 표기도 파일 트리와 같은 키(실제 표기)로 맞춘다.
        return toProjectRel(realRoot, await fs.promises.realpath(abs)) ?? rel
      } catch {
        /* 다음 후보 */
      }
    }
    return undefined
  }
  return Promise.all(targets.slice(0, MAX_LINK_TARGETS).map(resolveOne))
}
