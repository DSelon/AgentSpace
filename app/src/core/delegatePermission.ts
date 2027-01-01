import type { Provider } from '../shared/types'

/** 호출자의 권한 모드 -> 도구로 부른 서브의 권한 모드. 호출자보다 넓어지지 않게 한다 */
const MODES: Record<Provider, Record<string, Record<Provider, string>>> = {
  claude: {
    auto: { claude: 'auto', codex: 'auto', antigravity: 'auto' },
    default: { claude: 'default', codex: 'default', antigravity: 'default' },
    acceptEdits: { claude: 'acceptEdits', codex: 'default', antigravity: 'accept-edits' },
    plan: { claude: 'plan', codex: 'readOnly', antigravity: 'plan' }
  },
  // Codex auto는 작업 폴더 샌드박스 안에서만 자동이라 다른 AI의 auto보다 좁다
  codex: {
    auto: { claude: 'acceptEdits', codex: 'auto', antigravity: 'accept-edits' },
    default: { claude: 'default', codex: 'default', antigravity: 'default' },
    readOnly: { claude: 'default', codex: 'readOnly', antigravity: 'default' }
  },
  antigravity: {
    auto: { claude: 'auto', codex: 'auto', antigravity: 'auto' },
    default: { claude: 'default', codex: 'default', antigravity: 'default' },
    'accept-edits': { claude: 'acceptEdits', codex: 'default', antigravity: 'accept-edits' },
    plan: { claude: 'plan', codex: 'readOnly', antigravity: 'plan' }
  }
}

/** 모르는 값일 때의 가장 좁은 모드 */
const NARROWEST: Record<Provider, string> = { claude: 'plan', codex: 'readOnly', antigravity: 'plan' }

/** 좁은 것부터 */
const ORDER: Record<Provider, readonly string[]> = {
  claude: ['plan', 'default', 'acceptEdits', 'auto'],
  codex: ['readOnly', 'default', 'auto'],
  antigravity: ['plan', 'default', 'accept-edits', 'auto']
}

/** 두 모드 중 좁은 것. 모르는 값이 있으면 가장 좁은 것 */
export function narrowerPermission(provider: Provider, a: string, b: string): string {
  const [i, j] = [ORDER[provider].indexOf(a), ORDER[provider].indexOf(b)]
  return i < 0 || j < 0 ? NARROWEST[provider] : i <= j ? a : b
}

/**
 * 호출자가 지금 실제로 가진 권한. saved는 설정값, applied는 세션에 적용되었다고 확인된 모드다.
 * 둘이 다르면 좁은 쪽이고, 확인하지 못했으면 수동(default)보다 넓게 보지 않는다
 */
export function effectivePermission(provider: Provider, saved: string, applied: string | undefined): string {
  return narrowerPermission(provider, saved, applied ?? 'default')
}

export function delegatedPermission(caller: Provider, callerMode: string, child: Provider): string {
  return MODES[caller][callerMode]?.[child] ?? NARROWEST[child]
}
