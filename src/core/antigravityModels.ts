import type { AntigravityModelInfo } from '../shared/types'

/**
 * agy는 모델 id·이름에 추론 강도를 붙여 준다(gemini-4-neon-high, "Gemini 4 Neon (High)"). 앱은 Codex처럼 모델(계열)과 추론 강도를 나눠 다룬다.
 * 강도가 없는 모델("… (Thinking)", gemini-pro-orchestrator)은 id와 이름을 그대로 둔다.
 */

/** 낮은 것부터. 메뉴도 이 순서로 보인다 */
export const AGY_EFFORTS = ['low', 'medium', 'high', 'xhigh'] as const

const ID_EFFORT = new RegExp(`^(.+)-(${AGY_EFFORTS.join('|')})$`)
const BRAND_PREFIX = /^(?:Gemini|Claude) (?=\S)/
/** 버전이 앞에 오는 이름(3.1 Pro)은 다른 AI처럼 '이름 버전'(Pro 3.1)으로 바꾼다. 뒤의 괄호는 끝에 남긴다(Pro 3.1 (Thinking)) */
const VERSION_FIRST = /^(\d+(?:\.\d+)*) (.+?)( \([^()]+\))?$/

/** `agy models`의 (id, 이름) 목록을 계열 단위로 묶는다. id와 이름의 접미사가 같은 강도일 때만 강도로 본다. 기본 강도는 목록에 먼저 나온 것. 표시 이름 앞의 `Gemini `·`Claude `는 떼고 '이름 버전' 순서로 둔다 */
export function groupAgyModels(rows: { id: string; name: string }[]): AntigravityModelInfo[] {
  const out: AntigravityModelInfo[] = []
  for (const { id, name } of rows) {
    const suffix = ID_EFFORT.exec(id)
    const label = /^(.+?)\s*\(([^()]+)\)$/.exec(name)
    const effort = suffix && label && label[2].replace(/\s+/g, '').toLowerCase() === suffix[2] ? suffix[2] : undefined
    const familyId = effort ? suffix![1] : id
    const shortName = (effort ? label![1] : name).replace(BRAND_PREFIX, '').replace(VERSION_FIRST, '$2 $1$3')
    let family = out.find((m) => m.id === familyId)
    if (!family) out.push((family = { id: familyId, name: shortName, efforts: [], defaultEffort: effort ?? '' }))
    if (effort && !family.efforts.includes(effort)) family.efforts.push(effort)
  }
  const rank = (e: string): number => (AGY_EFFORTS as readonly string[]).indexOf(e)
  for (const m of out) m.efforts.sort((a, b) => rank(a) - rank(b))
  return out
}

/** 'gemini-4-neon-high' 형식의 id를 계열과 강도로. 목록에 그대로 있는 id(강도 없는 모델)나 모르는 계열은 그대로 둔다 */
export function splitAgyModel(id: string, models: readonly AntigravityModelInfo[] = []): { model: string; effort?: string } {
  if (models.some((m) => m.id === id)) return { model: id }
  const s = ID_EFFORT.exec(id)
  if (s && (models.length === 0 || models.some((m) => m.id === s[1]))) return { model: s[1], effort: s[2] }
  return { model: id }
}

/**
 * 화면에 보이고 agy에 적용할 모델·강도. 고른 값 → agy가 실행에서 알려 준 값 → 모델 목록의 첫 모델 순서이며(목록이 비어 있으면 빈 값),
 * 목록의 모델이 지원하지 않는 강도는 그 모델의 기본 강도로 바꾼다(강도가 없는 모델은 빈 문자열).
 */
export function agySelection(saved: { modelSetting?: string; effortSetting?: string; model?: string; effort?: string }, models: readonly AntigravityModelInfo[]): { model: string; effort: string } {
  const known = (id: string | undefined): { model: string; effort?: string } | undefined => {
    if (!id) return undefined
    const p = splitAgyModel(id, models)
    return models.length === 0 || models.some((m) => m.id === p.model) ? p : undefined
  }
  const chosen = known(saved.modelSetting)
  const ran = saved.model ? splitAgyModel(saved.model, models) : undefined // agy가 알려 준 값은 목록에 없어도 그대로 보인다
  const model = chosen?.model ?? ran?.model ?? models[0]?.id ?? ''
  const info = models.find((m) => m.id === model)
  const effort = saved.effortSetting ?? chosen?.effort ?? (ran?.model === model ? saved.effort || ran.effort : undefined)
  if (!info) return { model, effort: effort ?? '' }
  return { model, effort: effort && info.efforts.includes(effort) ? effort : info.defaultEffort }
}
