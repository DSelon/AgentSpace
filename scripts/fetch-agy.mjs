// 설치 파일에 동봉할 Antigravity CLI(agy)를 node_modules/.cache/agy에 받는다. 이미 고정한 파일이 있으면 받지 않는다.
// --optional(소스 실행): 받지 못해도 경고만 남기고 넘어간다. 앱은 PATH·공식 설치 위치의 agy를 쓰거나 '설치 필요'를 보인다.
// 버전을 올릴 때는 공식 설치 스크립트가 쓰는 매니페스트의 값으로 아래 세 값을 함께 바꾼다.
// https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/windows_amd64.json
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'

const VERSION = '1.6.3'
const URL_ = 'https://storage.googleapis.com/antigravity-public/antigravity-cli/1.6.3-6436761342181376/windows-x64/cli_windows_x64.exe'
const SHA512 = 'b9948976bc16b9afd21d15c049c57402741eabf16510ed892760c706e2474d82004bdf1f72a9adf730b9ace56e01fffd60005a4f11e00f691210c0d87d1b06f8'

/** 응답이 이만큼 오지 않으면(연결 포함) 그만둔다. 전체 시간은 제한하지 않아 느린 회선의 다운로드는 끊지 않는다 */
const IDLE_MS = 30_000

const target = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'node_modules', '.cache', 'agy', 'agy.exe')

async function sha512Of(file) {
  const hash = createHash('sha512')
  await pipeline(fs.createReadStream(file), hash)
  return hash.digest('hex')
}

async function main() {
  // 설치 파일은 Windows x64만 만든다. 다른 환경에서 소스를 실행하면 앱이 PATH의 agy를 쓴다
  if (process.platform !== 'win32') return
  if (fs.existsSync(target) && (await sha512Of(target)) === SHA512) return
  console.log(`Antigravity CLI ${VERSION} 받는 중...`)
  fs.mkdirSync(path.dirname(target), { recursive: true })
  const temp = `${target}.${process.pid}.tmp`
  const stalled = new AbortController()
  const timer = setTimeout(() => stalled.abort(new Error(`${IDLE_MS / 1000}초 동안 응답이 없습니다`)), IDLE_MS)
  try {
    const res = await fetch(URL_, { signal: stalled.signal })
    if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`)
    const alive = async function* (source) {
      for await (const chunk of source) {
        timer.refresh()
        yield chunk
      }
    }
    await pipeline(res.body, alive, fs.createWriteStream(temp), { signal: stalled.signal })
    const actual = await sha512Of(temp)
    if (actual !== SHA512) throw new Error(`SHA-512 불일치: ${actual}`)
    fs.renameSync(temp, target)
  } catch (e) {
    throw stalled.signal.aborted ? stalled.signal.reason : e
  } finally {
    clearTimeout(timer)
    fs.rmSync(temp, { force: true })
  }
}

main().catch((e) => {
  console.error(`Antigravity CLI를 받지 못했습니다: ${e.message}${e.cause ? ` (${e.cause.message})` : ''}`)
  if (!process.argv.includes('--optional')) process.exitCode = 1
})
