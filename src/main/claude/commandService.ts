import { query } from '@anthropic-ai/claude-agent-sdk'
import { resolveClaudePath } from './claudePath'
import type { CommandInfo } from '../../shared/types'

const TTL_MS = 60_000
const TIMEOUT_MS = 20_000

/**
 * 프로젝트에서 쓸 수 있는 슬래시 명령 목록. 입력이 오지 않는 세션을 열어 SDK의 supportedCommands()만 호출한다(모델 호출 없음).
 * 목록은 프로젝트의 skills/commands에 따라 달라지므로 프로젝트별로 잠깐 캐시한다.
 */
export class CommandService {
  private cache = new Map<string, { at: number; list: CommandInfo[] }>()

  async list(project: string, env: Record<string, string | undefined>): Promise<CommandInfo[]> {
    const hit = this.cache.get(project)
    if (hit && Date.now() - hit.at < TTL_MS) return hit.list
    const idle = (async function* (): AsyncGenerator<never> {
      await new Promise(() => undefined)
    })()
    const q = query({ prompt: idle, options: { cwd: project, env, persistSession: false, pathToClaudeCodeExecutable: resolveClaudePath() } })
    let timer: NodeJS.Timeout | undefined
    try {
      const commands = await Promise.race([
        q.supportedCommands(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('시간 초과')), TIMEOUT_MS)
        })
      ])
      const list = commands.map((c) => ({ name: c.name, description: c.description, argumentHint: c.argumentHint }))
      this.cache.set(project, { at: Date.now(), list })
      return list
    } finally {
      clearTimeout(timer)
      q.close()
    }
  }
}
