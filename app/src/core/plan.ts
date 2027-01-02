import type { AccountPlan } from '../shared/types'
import { isObj, str } from './guards'

const toTitleWords = (s: string): string =>
  s
    .replace(/_/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ')

/**
 * Claude `subscriptionType`·Codex `planType`을 표시용 AccountPlan으로 바꾼다.
 * - null·빈 문자열·'unknown'이면 null(요금제 없음 확인 → 지움)
 * - undefined이거나 문자열·null이 아니면 undefined(모름 → 기존 값 유지)
 * - '_'를 공백으로 바꾸고 각 낱말 첫 글자를 대문자로 한다(pro → Pro)
 */
export function planFromSubscriptionType(raw: unknown): AccountPlan | null | undefined {
  if (raw === null) return null
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim()
  if (!trimmed || trimmed.toLowerCase() === 'unknown') return null
  const name = toTitleWords(trimmed)
  return name ? { name } : null
}

/**
 * Antigravity `session/new`·`session/resume` 응답의 `_meta.antigravity.tier`를 표시용 AccountPlan으로 바꾼다.
 * - id가 'free-tier'면 name은 'Free'
 * - 그 외에는 name 앞의 'Google AI '를 뗀다(Pro, Ultra)
 * - detail에는 원래 tier.name을 남긴다
 * - tier가 없거나 해석할 수 없으면 undefined(모름 → 기존 값 유지)
 */
export function planFromAgyTier(tier: unknown): AccountPlan | undefined {
  if (!isObj(tier)) return undefined
  const id = str(tier.id).trim()
  const rawName = str(tier.name).trim()
  if (id === 'free-tier') return { name: 'Free', ...(rawName ? { detail: rawName } : {}) }
  if (!rawName) return undefined
  const name = rawName.replace(/^Google AI\s+/i, '').trim() || rawName
  return { name, detail: rawName }
}

/** ACP session 응답에서 `_meta.antigravity.tier`를 꺼내 AccountPlan으로 바꾼다 */
export function planFromAgySessionMeta(res: unknown): AccountPlan | undefined {
  if (!isObj(res) || !isObj(res._meta) || !isObj(res._meta.antigravity)) return undefined
  return planFromAgyTier(res._meta.antigravity.tier)
}
