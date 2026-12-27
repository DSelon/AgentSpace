import { splitAgyModel } from '../../../core/antigravityModels'
import { claudeChoiceName, claudeModelName, codexModelName } from '../../../core/modelName'
import { EFFORT_LEVELS, MODEL_CHOICES } from '../../../shared/providers'
import type { AgentMeta, Snapshot, SubagentMeta } from '../../../shared/types'
import { modelLabel } from '../../format'

/** 모델 칩 표시: 둘 다 버전까지. Claude는 별칭의 실제 모델 id에서(Opus 5.5), Codex·Antigravity는 목록의 표시 이름(모르면 id. 목록이 없으면 Codex는 '기본', Antigravity는 빈 문자열로 칩을 숨긴다) */
export function modelName(a: Pick<AgentMeta, 'provider' | 'model'>, snap: Pick<Snapshot, 'codexModels' | 'claudeModels' | 'antigravityModels'>, id: string): string {
  if (a.provider === 'claude') return claudeChoiceName(id, snap.claudeModels, a.model)
  if (a.provider === 'antigravity') return snap.antigravityModels.find((m) => m.id === id)?.name ?? id
  return snap.codexModels.find((m) => m.id === id)?.name ?? codexModelName(id) ?? (id || '기본')
}

/** 서브에이전트가 쓰는 모델 칩: 실행에서 확인한 모델 id를 같은 형식으로(아직 모르면 빈 문자열로 칩을 숨긴다) */
export function subModelName(a: Pick<AgentMeta, 'provider'>, snap: Pick<Snapshot, 'codexModels' | 'antigravityModels'>, model: string | undefined): string {
  if (!model) return ''
  if (a.provider === 'antigravity') {
    const family = splitAgyModel(model, snap.antigravityModels).model
    return snap.antigravityModels.find((m) => m.id === family)?.name ?? family
  }
  if (a.provider === 'codex') return snap.codexModels.find((m) => m.id === model)?.name ?? codexModelName(model) ?? model
  return claudeModelName(model) ?? modelLabel(model, MODEL_CHOICES)
}

/** 추론 강도 선택지: Claude는 고정 목록, Codex·Antigravity는 지금 고른 모델이 지원하는 값 */
export function effortChoices(a: AgentMeta, snap: Pick<Snapshot, 'codexModels' | 'antigravityModels'>): readonly string[] {
  if (a.provider === 'claude') return EFFORT_LEVELS
  const models = a.provider === 'antigravity' ? snap.antigravityModels : snap.codexModels
  return models.find((m) => m.id === a.modelSetting)?.efforts ?? []
}

/** 서브에이전트의 추론 강도 칩. agy는 모델 id에 붙은 강도를 쓴다 */
export function subEffort(a: Pick<AgentMeta, 'provider'>, snap: Pick<Snapshot, 'antigravityModels'>, s: SubagentMeta): string | undefined {
  return s.effort ?? (a.provider === 'antigravity' && s.model ? splitAgyModel(s.model, snap.antigravityModels).effort : undefined)
}

/** 모델 메뉴의 선택지 */
export function modelChoices(a: AgentMeta, snap: Snapshot): { id: string; name: string }[] {
  if (a.provider === 'claude') return MODEL_CHOICES.map((id) => ({ id, name: modelName(a, snap, id) }))
  return a.provider === 'codex' ? snap.codexModels : snap.antigravityModels
}
