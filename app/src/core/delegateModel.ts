import { EFFORT_LEVELS, MODEL_CHOICES, DEFAULT_EFFORT } from '../shared/providers'
import type { AntigravityModelInfo, ClaudeModelInfo, CodexModelInfo, Provider } from '../shared/types'
import { splitAgyModel } from './antigravityModels'
import { claudeModelName, codexModelName } from './modelName'

/** 도구로 부른 서브의 모델·강도. 지정한 것을 그대로 쓰거나 오류이며, 다른 모델로 바꾸지 않는다 */
export interface DelegateModel {
  /** 세션에 설정할 값(Claude는 별칭, Codex·agy는 모델 id) */
  model: string
  effort: string
  /** Claude에서 버전까지 적었으면 'Opus 5.6' */
  version?: string
}

export interface ModelLists {
  claude: readonly ClaudeModelInfo[]
  codex: readonly CodexModelInfo[]
  antigravity: readonly AntigravityModelInfo[]
}

const norm = (s: string): string => s.replace(/\s+/g, '').toLowerCase()
const NOT_LOADED = '모델 목록을 아직 받지 못했습니다. 잠시 뒤 다시 시도하세요.'

function checkEffort(effort: string | undefined, allowed: readonly string[], fallback: string, model: string): string {
  if (effort === undefined) return fallback
  const picked = allowed.find((e) => e === norm(effort))
  if (!picked) throw new Error(`${model} 모델은 추론 강도 '${effort}'를 지원하지 않습니다.${allowed.length > 0 ? ` 가능한 값: ${allowed.join(', ')}` : ''}`)
  return picked
}

function claudeModel(input: string, effort: string | undefined, models: readonly ClaudeModelInfo[]): DelegateModel {
  const label = claudeModelName(input.trim()) ?? input.trim()
  const m = /^([a-z]+)\s*(\d+(?:\.\d+)?)?$/i.exec(label)
  const alias = MODEL_CHOICES.find((a) => a === m?.[1]?.toLowerCase())
  if (!alias) throw new Error(`Claude Code에 '${input}' 모델이 없습니다. 가능한 값: ${MODEL_CHOICES.join(', ')} (버전은 'Opus 5.6'처럼)`)
  const version = m![2] ? `${alias.charAt(0).toUpperCase()}${alias.slice(1)} ${m![2]}` : undefined
  const info = models.find((x) => x.value === alias)
  const listed = claudeModelName(info?.resolvedModel)
  if (version && listed && listed !== version) throw new Error(`Claude Code에서 쓸 수 있는 ${alias} 모델은 ${listed}입니다. ${version}은 쓸 수 없습니다.`)
  return { model: alias, effort: checkEffort(effort, info?.efforts ?? EFFORT_LEVELS, DEFAULT_EFFORT, label), ...(version ? { version } : {}) }
}

function codexModel(input: string, effort: string | undefined, models: readonly CodexModelInfo[]): DelegateModel {
  if (models.length === 0) throw new Error(`Codex ${NOT_LOADED}`)
  const want = norm(input)
  const found = models.find((m) => [m.id, m.name, codexModelName(m.id) ?? m.id].some((n) => norm(n) === want))
  if (!found) throw new Error(`Codex에 '${input}' 모델이 없습니다. 가능한 모델: ${models.map((m) => m.name).join(', ')}`)
  return { model: found.id, effort: checkEffort(effort, found.efforts, found.defaultEffort, found.name) }
}

function agyModel(input: string, effort: string | undefined, models: readonly AntigravityModelInfo[]): DelegateModel {
  if (models.length === 0) throw new Error(`Antigravity ${NOT_LOADED}`)
  const want = norm(input)
  const byName = models.find((m) => norm(m.id) === want || norm(m.name) === want)
  const split = byName ? { model: byName.id, effort: undefined } : splitAgyModel(want, models)
  const found = byName ?? models.find((m) => norm(m.id) === norm(split.model))
  if (!found) throw new Error(`Antigravity에 '${input}' 모델이 없습니다. 가능한 모델: ${models.map((m) => m.name).join(', ')}`)
  if (split.effort && effort && norm(effort) !== split.effort) throw new Error(`모델 '${input}'의 추론 강도(${split.effort})와 effort(${effort})가 다릅니다.`)
  return { model: found.id, effort: checkEffort(effort ?? split.effort, found.efforts, found.defaultEffort, found.name) }
}

/** 지정한 모델·강도를 확인한다. 쓸 수 없으면 사용할 수 있는 이름을 담아 던진다 */
export function resolveDelegateModel(provider: Provider, model: string, effort: string | undefined, lists: ModelLists): DelegateModel {
  if (provider === 'claude') return claudeModel(model, effort, lists.claude)
  if (provider === 'codex') return codexModel(model, effort, lists.codex)
  return agyModel(model, effort, lists.antigravity)
}

/** 세션을 연 뒤 실제로 적용된 모델·강도가 요청과 같은지. 다르면 사유 */
export function modelMismatch(provider: Provider, wanted: DelegateModel, actual: { model?: string; effort?: string }): string | undefined {
  const fail = (got: string): string => `요청한 모델(${wanted.version ?? wanted.model}${provider === 'antigravity' && wanted.effort ? ` ${wanted.effort}` : ''})이 적용되지 않았습니다(실제: ${got}). 다른 모델로 대체하지 않습니다.`
  if (provider === 'claude') {
    const name = claudeModelName(actual.model)
    const ok = name !== undefined && (wanted.version ? name === wanted.version : name.toLowerCase().startsWith(wanted.model))
    return ok ? undefined : fail(name ?? actual.model ?? '알 수 없음')
  }
  if (provider === 'codex') return actual.model === wanted.model ? undefined : fail(actual.model ?? '알 수 없음')
  const ok = actual.model === wanted.model && (!wanted.effort || actual.effort === wanted.effort)
  return ok ? undefined : fail([actual.model ?? '알 수 없음', actual.effort].filter(Boolean).join(' '))
}
