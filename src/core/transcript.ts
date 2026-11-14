export type TranscriptPlan = { type: 'ready' } | { type: 'copy'; fromId: string } | { type: 'missing' }

/**
 * resume 전에 세션 transcript를 대상 계정 폴더에 어떻게 준비할지 결정한다.
 * - 마지막으로 쓴 계정이 따로 있고 거기에 파일이 있으면 그것이 가장 최신이므로 항상 그쪽에서 복사
 * - 그렇지 않고 대상에 이미 있으면 그대로 사용
 * - 없으면 다른 계정 중 파일이 있는 첫 계정에서 복사, 어디에도 없으면 missing
 */
export function planTranscript(input: {
  targetId: string
  lastUsedId?: string
  accountIds: string[]
  has: (accountId: string) => boolean
}): TranscriptPlan {
  const { targetId, lastUsedId, accountIds, has } = input
  if (lastUsedId && lastUsedId !== targetId && accountIds.includes(lastUsedId) && has(lastUsedId)) {
    return { type: 'copy', fromId: lastUsedId }
  }
  if (has(targetId)) return { type: 'ready' }
  const other = accountIds.find((id) => id !== targetId && has(id))
  return other ? { type: 'copy', fromId: other } : { type: 'missing' }
}
