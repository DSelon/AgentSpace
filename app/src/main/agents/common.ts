import { defaultPermissionOf } from '../../shared/providers'
import type { AgentRecord } from '../store'

/** 고른 값이 허용 목록에 없으면 던진다(null=기본값으로 되돌림, undefined=그대로는 통과) */
export function assertAllowed(value: string | null | undefined, allowed: readonly string[], label: string): void {
  if (typeof value === 'string' && !allowed.includes(value)) throw new Error(`지원하지 않는 ${label}입니다.`)
}

/** 모델 id 없이 /model을 입력했을 때의 안내 */
export function modelUsageText(models: readonly { id: string }[]): string {
  const list = models.map((m) => m.id).join(', ')
  return `모델 id를 함께 입력하세요(/model <모델 id>). 사용 가능: ${list || '목록을 아직 받지 못했습니다'}`
}

/** 에이전트의 권한 모드(고른 적이 없으면 제공자 기본값) */
export function permissionOf(agent: AgentRecord): string {
  return agent.permissionSetting ?? defaultPermissionOf(agent.provider ?? 'claude')
}
