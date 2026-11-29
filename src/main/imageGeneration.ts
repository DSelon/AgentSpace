import path from 'node:path'

/** 이미지 생성 카드(tool === 'ImageGeneration')가 가리키는 이미지의 정규화된 절대 경로. 없으면 undefined */
export function savedImagePath(item: { tool?: string; input?: unknown }): string | undefined {
  if (item.tool !== 'ImageGeneration' || typeof item.input !== 'object' || item.input === null) return undefined
  const saved = (item.input as { savedPath?: unknown }).savedPath
  return typeof saved === 'string' && path.isAbsolute(saved) ? path.resolve(saved) : undefined
}
