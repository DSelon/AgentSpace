// AI(제공자)별 이름과 선택지: 모델, 추론 강도, 권한 모드와 기본값.
import type { Provider } from './types'

export const PROVIDERS: readonly Provider[] = ['claude', 'codex', 'antigravity']

export const PROVIDER_LABEL: Record<Provider, string> = { claude: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity' }

/** Agent SDK ModelInfo(supportedModels)의 별칭 행. 'default'(미지정)는 목록에 두지 않는다 */
export const MODEL_CHOICES = ['opus', 'sonnet', 'fable', 'haiku'] as const

/** Agent SDK EffortLevel */
export const EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'] as const

/**
 * 에이전트에 모델/추론 강도를 고른 적이 없을 때 선택되어 있는 값.
 * Claude Code 기본: 모델은 'default'(구독/API 계정 모두 Opus 5.5), 추론 강도는 모델 기본값(Opus 5.6·Sonnet 5.6·Fable 5.2·Haiku 5.5 모두 medium).
 */
export const DEFAULT_MODEL: (typeof MODEL_CHOICES)[number] = 'opus'
export const DEFAULT_EFFORT: (typeof EFFORT_LEVELS)[number] = 'medium'

/**
 * 권한 모드 선택지(Agent SDK PermissionMode). 권한 무시(bypassPermissions)는 두지 않는다.
 * 승인이 필요한 도구 호출은 대화 창의 승인 요청(canUseTool)으로 묻는다.
 */
export const PERMISSION_MODES = [
  { id: 'auto', label: '자동', desc: 'Claude가 권한 결정을 처리합니다' },
  { id: 'default', label: '수동', desc: '변경하기 전에 항상 확인합니다' },
  { id: 'acceptEdits', label: '편집 자동 수락', desc: '모든 파일 편집을 자동으로 수락합니다' },
  { id: 'plan', label: '계획', desc: '변경하기 전에 계획을 세웁니다' }
] as const
export type PermissionModeId = (typeof PERMISSION_MODES)[number]['id']
export const DEFAULT_PERMISSION: PermissionModeId = 'auto'

/**
 * Codex 권한 모드 선택지. app-server의 승인 정책(approvalPolicy)과 샌드박스(sandbox)를 묶은 것이다.
 * 위험 전체 접근(danger-full-access)·승인 없음(never)은 두지 않는다.
 */
export const CODEX_PERMISSION_MODES = [
  { id: 'auto', label: '자동', desc: '작업 폴더 안에서 편집·실행합니다', approval: 'on-request', sandbox: 'workspace-write' },
  { id: 'default', label: '수동', desc: '신뢰하지 않는 명령을 확인합니다', approval: 'untrusted', sandbox: 'workspace-write' },
  { id: 'readOnly', label: '읽기 전용', desc: '읽기만 하고 변경은 확인합니다', approval: 'on-request', sandbox: 'read-only' }
] as const
export const DEFAULT_CODEX_PERMISSION = 'auto'

/**
 * Antigravity 권한 모드 선택지. agy의 실행 모드(--mode accept-edits|auto|plan)와 같은 id를 ACP session/set_mode로 보낸다.
 * 'default'(수동)는 세션을 열었을 때의 agy 기본 모드(도구마다 확인)를 쓴다. 승인 무시(--dangerously-skip-permissions)는 두지 않는다.
 */
export const ANTIGRAVITY_PERMISSION_MODES = [
  { id: 'default', label: '수동', desc: '변경하기 전에 항상 확인합니다' },
  { id: 'accept-edits', label: '편집 자동 수락', desc: '파일 편집을 자동으로 수락합니다' },
  { id: 'auto', label: '자동', desc: 'Antigravity가 권한 결정을 처리합니다' },
  { id: 'plan', label: '계획', desc: '변경하기 전에 계획을 세웁니다' }
] as const
export const DEFAULT_ANTIGRAVITY_PERMISSION = 'auto'

/** 제공자별 권한 모드 선택지와 기본값 */
export function permissionModesOf(provider: Provider): readonly { id: string; label: string; desc: string }[] {
  return provider === 'codex' ? CODEX_PERMISSION_MODES : provider === 'antigravity' ? ANTIGRAVITY_PERMISSION_MODES : PERMISSION_MODES
}
export function defaultPermissionOf(provider: Provider): string {
  return provider === 'codex' ? DEFAULT_CODEX_PERMISSION : provider === 'antigravity' ? DEFAULT_ANTIGRAVITY_PERMISSION : DEFAULT_PERMISSION
}
