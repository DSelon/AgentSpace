import type { ClaudeModelInfo } from '../shared/types'

const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1)

/**
 * Claude 모델 id를 '패밀리 버전'(Opus 5.5)으로. claude-opus-5-5, claude-opus-4-1-20250805, claude-sonnet-4-20250514,
 * claude-3-5-haiku-20241022, 끝의 [1m] 같은 접미사까지 처리한다. 알아볼 수 없으면 undefined.
 */
export function claudeModelName(id: string | undefined): string | undefined {
  if (!id) return undefined
  const s = id.toLowerCase().replace(/\[[^\]]*\]$/, '')
  const version = (major: string, minor?: string): string => (minor ? `${major}.${minor}` : major)
  const a = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/.exec(s)
  if (a) return `${cap(a[1])} ${version(a[2], a[3])}`
  const b = /^claude-(\d+)(?:-(\d{1,2}))?-([a-z]+)(?:-\d{8})?$/.exec(s)
  if (b) return `${cap(b[3])} ${version(b[1], b[2])}`
  return undefined
}

/**
 * Codex 모델 id·표시 이름을 '이름 버전'(Luna 6)으로. 이름이 없으면 'GPT 5.5'.
 * gpt-6-luna·GPT-6-Luna → Luna 6, GPT-5.3-Codex-Spark → Codex Spark 5.3. 알아볼 수 없으면(o3, gpt-oss-120b 등) undefined.
 */
export function codexModelName(id: string | undefined): string | undefined {
  const m = /^gpt-(\d+(?:\.\d+)*)((?:[- ][a-z]+)*)$/i.exec(id ?? '')
  if (!m) return undefined
  const words = m[2].split(/[- ]/).filter(Boolean).map((w) => cap(w.toLowerCase()))
  return `${words.join(' ') || 'GPT'} ${m[1]}`
}

/**
 * 모델 선택지(별칭 opus 등)의 표시 이름. SDK가 알려 준 별칭의 실제 모델 id(resolvedModel)에서 버전까지 구하고,
 * 모르면 최근 실행에서 확인한 모델 id(별칭이 들어 있을 때만), 그것도 모르면 별칭만(Opus)
 */
export function claudeChoiceName(alias: string, models: readonly ClaudeModelInfo[], lastRunModel?: string): string {
  const resolved = models.find((m) => m.value === alias)?.resolvedModel
  const fromRun = lastRunModel && lastRunModel.toLowerCase().includes(alias.toLowerCase()) ? lastRunModel : undefined
  return claudeModelName(resolved) ?? claudeModelName(fromRun) ?? cap(alias)
}
