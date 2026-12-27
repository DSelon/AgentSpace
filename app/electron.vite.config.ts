import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'
import { readFileSync } from 'node:fs'

const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string }

// main/preload 진입점은 기본값(src/main/index.ts, src/preload/index.ts), renderer는 src/renderer/index.html.
// package.json이 "type": "module"이라 main은 ESM, preload는 ESM(.mjs)으로 빌드된다.
export default defineConfig({
  main: {},
  preload: {},
  renderer: {
    plugins: [react()],
    define: { __APP_VERSION__: JSON.stringify(version) }
  }
})
