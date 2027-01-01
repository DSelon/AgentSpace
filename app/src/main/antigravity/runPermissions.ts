import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { assertRealInside } from '../files/realPath'

// agy는 수동·계획 모드에서도 파일 쓰기에 승인을 묻지 않는다(1.6.x ACP로 확인). 도구로 부른 agy 서브는 앱 전용 설정 폴더
// (--cli_dir_name)로 열어 묻게 한다. 로그인 토큰·대화 기록 위치는 그대로이고 계정의 settings.json은 고치지 않는다.

export const RUN_CLI_DIR = 'agentspace-run'

/** 항상 묻게 할 것. ask는 계정 설정의 allow보다 우선한다(확인). write_file은 edit_file과 내장 서브의 쓰기에도 걸린다 */
const ASK = ['write_file(*)', 'command(*)', 'mcp(*)']

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)

const readIfExists = (file: string): string | undefined => {
  try {
    return fs.readFileSync(file, 'utf-8')
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw e
  }
}

/** 계정의 설정(모델·deny·allow 등)을 그대로 두고 묻는 규칙만 더한 실행용 설정 */
function runSettings(user: Obj): Obj {
  const permissions = isObj(user.permissions) ? user.permissions : {}
  const asked = Array.isArray(permissions.ask) ? permissions.ask : []
  const out: Obj = { ...user, permissions: { ...permissions, ask: [...new Set([...asked, ...ASK])] } }
  delete out.toolPermission // 'always-proceed'면 명령·워크플로를 묻지 않는다
  return out
}

/** 실행용 설정 파일을 만든다. 같은 파일을 읽는 agy가 있을 수 있어 임시 파일로 쓰고 바꿔 넣는다 */
export function writeRunSettings(configDir: string): void {
  const base = path.join(configDir, '.gemini', 'antigravity-cli')
  let user: unknown
  try {
    const text = readIfExists(path.join(base, 'settings.json'))
    user = text === undefined ? {} : JSON.parse(text.replace(/^\uFEFF/, ''))
  } catch {
    user = undefined
  }
  // 못 읽은 채 진행하면 사용자의 deny 규칙이 빠져 권한이 넓어진다
  if (!isObj(user)) throw new Error('Antigravity 계정의 settings.json을 읽을 수 없어 도구로 부른 서브를 열지 않습니다.')
  const file = path.join(base, RUN_CLI_DIR, 'settings.json')
  const content = JSON.stringify(runSettings(user), null, 2)
  if (readIfExists(file) === content) return
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.${randomUUID()}.tmp`
  fs.writeFileSync(tmp, content, 'utf-8')
  try {
    fs.renameSync(tmp, file)
  } finally {
    fs.rmSync(tmp, { force: true })
  }
}

/** 대상이 끊긴 링크를 지나면 그 링크를 따라 밖에 쓸 수 있다 */
async function assertNoBrokenLink(abs: string): Promise<void> {
  for (let p = abs; path.dirname(p) !== p; p = path.dirname(p)) {
    const stat = await fs.promises.lstat(p).catch(() => undefined)
    if (stat?.isSymbolicLink()) await fs.promises.realpath(p)
  }
}

/** 모든 경로가 실제 위치 기준으로 작업 폴더 안인지 */
export async function writesInside(project: string, paths: string[]): Promise<boolean> {
  if (paths.length === 0) return false
  try {
    for (const p of paths) {
      const abs = path.resolve(project, p)
      await assertNoBrokenLink(abs)
      await assertRealInside(project, abs)
    }
    return true
  } catch {
    return false
  }
}
