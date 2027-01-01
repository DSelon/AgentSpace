/** AI CLI(agy, claude, codex)별 인자 해석: 비대화 실행이면 지시·모델·역할을 뽑는다 */
import type { Provider } from '../shared/types'
import type { AgentCliCall } from './agentCli'
import type { Word } from './shellWords'

const literal = (w: Word | undefined): string | undefined => (w && !w.dynamic && w.text !== '-' && w.text.trim() ? w.text : undefined)

/** --name=value 형태를 [이름, 값]으로 */
function flagOf(w: Word): [string, Word | undefined] {
  const eq = w.text.startsWith('--') ? w.text.indexOf('=') : -1
  return eq < 0 ? [w.text, undefined] : [w.text.slice(0, eq), { text: w.text.slice(eq + 1), dynamic: w.dynamic }]
}

const HELP = new Set(['--help', '-h', '--version', '-v', '-V'])

/** 지시 속 에이전트 정의 파일 경로(agents 폴더 바로 아래의 .md·.toml) */
const AGENT_FILE = /(?<![\w-])agents[\\/]+([\p{L}\p{N}_][\p{L}\p{N}_.-]*?)\.(?:md|toml)(?![A-Za-z0-9_-]|\.\w)/giu

/** 지시에 나온 정의 파일의 이름이 한 가지면 그 이름(둘 이상이면 어느 역할인지 알 수 없다) */
function roleInPrompt(prompt: string): string | undefined {
  const names = new Set([...prompt.matchAll(AGENT_FILE)].map((m) => m[1]!))
  return names.size === 1 ? [...names][0] : undefined
}

/** --agent 값의 이름. 경로면 파일 이름 */
const roleOfFlag = (w: Word): string | undefined => literal(w)?.split(/[\\/]/).pop()!.replace(/\.(md|toml)$/i, '') || undefined

/** flag: --agent 값. 주어졌는데 알 수 없으면(변수 등) 지시에서 대신 찾지 않는다 */
const call = (provider: Provider, prompt: Word | undefined, model: Word | undefined, flag?: Word, events?: boolean): AgentCliCall => {
  const p = literal(prompt)
  const m = literal(model)
  const agent = flag ? roleOfFlag(flag) : p && roleInPrompt(p)
  return { provider, ...(p ? { prompt: p } : {}), ...(m ? { model: m } : {}), ...(agent ? { agent } : {}), ...(events ? { events } : {}) }
}

const isJsonFormat = (w: Word | undefined): boolean => /^(stream-)?json$/.test(w?.text ?? '')

function agy(args: Word[]): AgentCliCall | undefined {
  let prompt: Word | undefined
  let model: Word | undefined
  let agent: Word | undefined
  let print = false
  let events = false
  for (let i = 0; i < args.length; i++) {
    const [name, inline] = flagOf(args[i]!)
    if (name === '-p' || name === '--print' || name === '--prompt') {
      print = true
      prompt = inline ?? (args[i + 1]?.text.startsWith('-') ? undefined : args[++i])
    } else if (name === '--model') model = inline ?? args[++i]
    else if (name === '--agent') agent = inline ?? args[++i]
    else if (name === '--output-format') events = isJsonFormat(inline ?? args[++i])
    else if (HELP.has(name)) return undefined
  }
  return print ? call('antigravity', prompt, model, agent, events) : undefined
}

const CLAUDE_VALUE = new Set(['--output-format', '--input-format', '--permission-mode', '--append-system-prompt', '--system-prompt', '--max-turns', '--settings', '--session-id', '--agents', '--fallback-model', '--max-budget-usd', '--effort', '--resume', '-r', '--setting-sources', '--json-schema', '--permission-prompt-tool', '--name', '-n', '--debug-file'])
const CLAUDE_VARIADIC = new Set(['--allowedTools', '--allowed-tools', '--disallowedTools', '--disallowed-tools', '--add-dir', '--mcp-config', '--tools'])

function claude(args: Word[]): AgentCliCall | undefined {
  let prompt: Word | undefined
  let model: Word | undefined
  let agent: Word | undefined
  let print = false
  let events = false
  for (let i = 0; i < args.length; i++) {
    const [name, inline] = flagOf(args[i]!)
    if (HELP.has(name)) return undefined
    if (name === '-p' || name === '--print') print = true
    else if (name === '--model') model = inline ?? args[++i]
    else if (name === '--agent') agent = inline ?? args[++i]
    else if (name === '--output-format') events = isJsonFormat(inline ?? args[++i])
    else if (CLAUDE_VALUE.has(name)) i += inline ? 0 : 1
    else if (CLAUDE_VARIADIC.has(name)) {
      while (!inline && args[i + 1] && !args[i + 1]!.text.startsWith('-')) i++
    } else if (!name.startsWith('-')) prompt ??= args[i]
  }
  return print ? call('claude', prompt, model, agent, events) : undefined
}

const CODEX_VALUE = new Set(['-m', '--model', '-c', '--config', '-C', '--cd', '-s', '--sandbox', '-i', '--image', '-p', '--profile', '-a', '--ask-for-approval', '-o', '--output-last-message', '--output-schema', '--color', '--add-dir', '--enable', '--disable', '--local-provider'])

function codex(args: Word[]): AgentCliCall | undefined {
  let model: Word | undefined
  let sub = false
  let last = false
  let events = false
  const positional: Word[] = []
  for (let i = 0; i < args.length; i++) {
    const [name, inline] = flagOf(args[i]!)
    if (name === '--help' || name === '--version' || name === '-h' || name === '-V') return undefined
    if (name === '-m' || name === '--model') model = inline ?? args[++i]
    else if (name === '--last') last = true
    else if (name === '--json' || name === '--experimental-json') events = true
    else if (CODEX_VALUE.has(name)) i += inline ? 0 : 1
    else if (name.startsWith('-') && name !== '-') continue
    else if (!sub) {
      if (name !== 'exec' && name !== 'e') return undefined
      sub = true
    } else positional.push(args[i]!)
  }
  if (!sub || positional[0]?.text === 'help') return undefined
  if (positional[0]?.text === 'resume') positional.splice(0, last ? 1 : 2)
  else if (positional[0]?.text === 'review') positional.length = 0
  return call('codex', positional[0], model, undefined, events)
}

/** 실행 파일 이름 -> 인자 해석 */
export const CLIS: Record<string, (args: Word[]) => AgentCliCall | undefined> = { agy, claude, codex }
