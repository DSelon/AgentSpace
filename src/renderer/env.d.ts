/// <reference types="vite/client" />
import type { Api } from '../shared/types'

declare global {
  /** package.json version. 빌드 시점에 electron.vite.config.ts의 define으로 주입 */
  const __APP_VERSION__: string
  interface Window {
    api: Api
  }
}

export {}
