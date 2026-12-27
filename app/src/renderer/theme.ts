import { useEffect, useState } from 'react'
import type { ThemeSetting } from '../shared/types'

export type ResolvedTheme = 'dark' | 'light'

const query = (): MediaQueryList => window.matchMedia('(prefers-color-scheme: dark)')

export function resolveTheme(setting: ThemeSetting): ResolvedTheme {
  return setting === 'system' ? (query().matches ? 'dark' : 'light') : setting
}

/** 설정에 맞는 테마를 <html data-theme>에 적용하고(시스템이면 OS 변경을 따라감), 적용된 테마를 돌려준다 */
export function useTheme(setting: ThemeSetting): ResolvedTheme {
  const [resolved, setResolved] = useState<ResolvedTheme>(() => resolveTheme(setting))
  useEffect(() => {
    const apply = (): void => {
      const next = resolveTheme(setting)
      document.documentElement.dataset.theme = next
      setResolved(next)
    }
    apply()
    const mq = query()
    mq.addEventListener('change', apply)
    return () => mq.removeEventListener('change', apply)
  }, [setting])
  return resolved
}
