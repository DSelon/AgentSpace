/**
 * 셸 명령에서 다른 AI CLI의 비대화 실행(agy -p, codex exec, claude -p)을 알아낸다.
 * 따옴표·heredoc·주석 안의 언급은 명령이 아니다. 지시가 변수·파일·파이프라 글자로 알 수 없으면 prompt를 비운다(추측하지 않는다).
 * 역할(agent)은 --agent 값, 없으면 지시에 나온 agents/<이름>.md·.toml이 한 가지일 때 그 이름이다.
 */
import type { Provider } from '../shared/types'

export interface AgentCliCall {
  provider: Provider
  prompt?: string
  model?: string
  /** 에이전트 정의 이름(reviewer 등). 알 수 없으면 없음 */
  agent?: string
  /** 출력을 JSON 이벤트로 요청함(--output-format json·stream-json, codex --json) */
  events?: boolean
  /** 출력을 파일·변수로 보냄(도구 결과에 없거나 순서가 바뀔 수 있다) */
  redirected?: boolean
  /** 표준 오류를 버림 */
  muted?: boolean
  /** 바로 앞 호출에 이어진 연산자 */
  after?: '||' | '&&'
  /** 반복문이 있는 명령(실행 횟수를 알 수 없다) */
  loop?: boolean
}

export type ShellKind = 'posix' | 'powershell'

interface Word {
  text: string
  /** 변수·명령 치환이 있어 실행 전에는 값을 알 수 없음 */
  dynamic: boolean
}

const HEREDOC = /^<<-?\s*(['"]?)([^\s'";|&<>()]+)\1/

/** at(줄 시작)부터 heredoc 본문들을 건너뛴 다음 위치 */
function skipHeredocs(src: string, at: number, ends: string[]): number {
  let i = at
  while (ends.length > 0 && i < src.length) {
    const end = src.indexOf('\n', i)
    const stop = end < 0 ? src.length : end
    if (src.slice(i, stop).trim() === ends[0]) ends.shift()
    i = stop + 1
  }
  return i
}

/**
 * at의 '"'부터가 통째로 "$(cat <<EOF … EOF)"이고 본문이 실행 전에 확정되면(구분자에 따옴표, 또는 본문에 $·백틱·백슬래시 없음)
 * 본문과 닫는 따옴표 다음 위치
 */
function catHeredoc(src: string, at: number): { text: string; end: number } | undefined {
  const open = /^"\$\(cat[ \t]+<<(-?)[ \t]*(['"]?)([^\s'";|&<>()\\]+)\2[ \t]*\r?\n/.exec(src.slice(at))
  if (!open) return undefined
  const [head, dash, quote, delimiter] = open
  const lines: string[] = []
  for (let i = at + head.length; i < src.length; ) {
    const stop = src.indexOf('\n', i)
    if (stop < 0) return undefined
    let line = src.slice(i, stop).replace(/\r$/, '')
    if (dash) line = line.replace(/^\t+/, '')
    i = stop + 1
    if (line !== delimiter) {
      lines.push(line)
      continue
    }
    // 끝 줄 뒤에는 )" 만 오고 낱말이 거기서 끝나야 한다
    const close = /^\s*\)"(?=$|[\s;|&<>)])/.exec(src.slice(i))
    const text = lines.join('\n').replace(/\n+$/, '')
    if (!close || (!quote && /[$`\\]/.test(text))) return undefined
    return { text, end: i + close[0].length }
  }
  return undefined
}

interface CommandInfo {
  redirected?: boolean
  muted?: boolean
  after?: '||' | '&&'
}

/** 명령 문자열을 단순 명령(낱말 목록)들로 나눈다. $( ) 안의 명령도 따로 담는다. info: 명령별 리다이렉션·연결. captured: 치환 안 */
function split(src: string, shell: ShellKind, info = new Map<Word[], CommandInfo>(), captured = false): Word[][] {
  const out: Word[][] = []
  const ps = shell === 'powershell'
  const escape = ps ? '`' : '\\'
  let words: Word[] = []
  let word: Word | undefined
  let redirect = false // 다음 낱말은 리다이렉션 대상
  let fileTo: 'out' | 'err' | undefined // 다음 낱말이 리다이렉션 대상인 흐름
  let meta: CommandInfo = {}
  let operator = ''
  let pipeline: CommandInfo[] = []
  const heredocs: string[] = []
  let i = 0
  const add = (s: string): void => {
    word ??= { text: '', dynamic: false }
    word.text += s
  }
  const endWord = (): void => {
    if (!word) return
    if (!redirect) words.push(word)
    else if (fileTo) {
      if (!/^(\/dev\/null|nul|\$null)$/i.test(word.text)) meta.redirected = true
      else if (fileTo === 'out') meta.redirected = true
      else meta.muted = true
    }
    redirect = false
    word = undefined
  }
  const endCommand = (op = ''): void => {
    endWord()
    redirect = false
    fileTo = undefined
    if (words.length > 0) {
      out.push(words)
      if (captured) meta.redirected = true
      if (operator === '||' || operator === '&&') meta.after = operator
      // 파이프 끝을 파일로 보내면 앞 명령의 출력도 파일로 간다
      pipeline.push(meta)
      if (op !== '|') {
        if (meta.redirected) for (const m of pipeline) m.redirected = true
        pipeline = []
      }
      info.set(words, meta)
      operator = op
    } else if (op !== '\n') operator = op
    meta = {}
    words = []
  }
  /** from의 '(' 와 짝이 되는 ')' 위치(따옴표 안은 건너뜀) */
  const closing = (from: number): number => {
    let depth = 0
    let quote = ''
    const bodies: string[] = [] // 본문을 건너뛸 heredoc의 끝 낱말
    for (let k = from; k < src.length; k++) {
      const c = src[k]!
      if (quote) {
        if (c === escape && quote === '"') k++
        else if (c === quote) quote = ''
      } else if (!ps && c === '<' && src[k + 1] === '<' && src[k + 2] !== '<') {
        const m = HEREDOC.exec(src.slice(k))
        if (m) bodies.push(m[2]!)
        k += m ? m[0].length - 1 : 1
      } else if (c === '\n' && bodies.length > 0) {
        // heredoc 본문의 따옴표·괄호는 치환의 짝이 아니다
        k = skipHeredocs(src, k + 1, bodies) - 1
      } else if (c === escape) k++
      else if (c === '"' || c === "'") quote = c
      else if (c === '(') depth++
      else if (c === ')' && --depth === 0) return k
    }
    return src.length
  }
  /** 치환($(...), `...`, $name)이면 읽고 true */
  const substitution = (): boolean => {
    const c = src[i]!
    if (c === '$' && src[i + 1] === '(') {
      const end = closing(i + 1)
      out.push(...split(src.slice(i + 2, end), shell, info, true))
      add('')
      word!.dynamic = true
      i = end + 1
      return true
    }
    if (!ps && c === '`') {
      const end = src.indexOf('`', i + 1)
      const stop = end < 0 ? src.length : end
      out.push(...split(src.slice(i + 1, stop), shell, info, true))
      add('')
      word!.dynamic = true
      i = stop + 1
      return true
    }
    if (c === '$' && /[A-Za-z_{0-9@*?]/.test(src[i + 1] ?? '')) {
      add(c)
      word!.dynamic = true
      i++
      return true
    }
    return false
  }

  while (i < src.length) {
    const c = src[i]!
    // 낱말 전체(또는 --이름= 의 값 전체)가 cat heredoc이면 본문이 곧 그 글자다
    const doc = !ps && c === '"' && (!word || /^--[\w-]+=$/.test(word.text)) ? catHeredoc(src, i) : undefined
    if (doc) {
      add(doc.text)
      i = doc.end
      continue
    }
    // PowerShell here-string: @' ... '@
    if (ps && c === '@' && (src[i + 1] === "'" || src[i + 1] === '"')) {
      const q = src[i + 1]!
      const end = src.indexOf(`\n${q}@`, i + 2)
      const stop = end < 0 ? src.length : end
      add(src.slice(i + 2, stop).replace(/^\r?\n/, '').replace(/\r$/, ''))
      if (q === '"' && /\$/.test(word!.text)) word!.dynamic = true
      i = end < 0 ? src.length : end + 3
    } else if (c === "'") {
      let k = i + 1
      let text = ''
      while (k < src.length) {
        if (src[k] === "'") {
          if (ps && src[k + 1] === "'") {
            text += "'"
            k += 2
            continue
          }
          break
        }
        text += src[k++]
      }
      add(text)
      i = k + 1
    } else if (c === '"') {
      add('')
      i++
      while (i < src.length && src[i] !== '"') {
        const d = src[i]!
        if (d === escape && (ps || /[$`"\\\n]/.test(src[i + 1] ?? ''))) {
          if (src[i + 1] !== '\n') add(src[i + 1] ?? '')
          i += 2
        } else if (!substitution()) {
          add(d)
          i++
        }
      }
      // PowerShell의 "" 는 따옴표 글자
      if (ps && src[i + 1] === '"') add('"')
      i++
    } else if (c === escape) {
      if (src[i + 1] !== '\n' && src[i + 1] !== '\r') add(src[i + 1] ?? '')
      i += src[i + 1] === '\r' ? 3 : 2
    } else if (substitution()) {
      continue
    } else if (c === '#' && !word) {
      while (i < src.length && src[i] !== '\n') i++
    } else if (!ps && c === '<' && src[i + 1] === '<' && src[i + 2] !== '<') {
      const m = HEREDOC.exec(src.slice(i))
      endWord()
      if (m) heredocs.push(m[2]!)
      i += m ? m[0].length : 2
    } else if (c === '>' || c === '<') {
      const fd = word && /^(\d+|\*)$/.test(word.text) ? word.text : undefined
      if (fd) word = undefined
      const stream = c !== '>' || src[i + 1] === '&' ? undefined : fd === '2' ? 'err' : 'out'
      endWord()
      i++
      while (src[i] === '>' || src[i] === '<') i++
      if (src[i] === '&') {
        i++
        while (/[\d-]/.test(src[i] ?? '')) i++
      } else {
        redirect = true
        fileTo = stream
      }
    } else if (c === '\n') {
      endCommand('\n')
      i++
      i = skipHeredocs(src, i, heredocs) // heredoc 본문은 명령이 아니다
    } else if (c === ';' || c === '|' || c === '&' || c === '(' || c === ')' || c === '{' || c === '}') {
      let op = c
      if ((c === '{' || c === '}') && (word || !/\s|^$/.test(src[i + 1] ?? ''))) {
        add(c)
      } else {
        if ((c === '|' || c === '&') && src[i + 1] === c) op += c
        endCommand(op)
      }
      i += op.length
    } else if (/\s/.test(c)) {
      endWord()
      i++
    } else {
      add(c)
      i++
    }
  }
  endCommand()
  return out
}

const baseName = (path: string): string => path.split(/[\\/]/).pop()!.toLowerCase().replace(/\.(exe|cmd|bat|ps1)$/, '')

const PREFIXES = new Set(['then', 'do', 'else', 'if', 'elif', 'while', '!', 'time', 'nohup', 'exec', 'env', 'command', 'call', 'stdbuf', 'winpty'])

/** 앞의 환경변수 대입·timeout 같은 접두어를 뺀 [명령, ...인자] */
function strip(words: Word[]): Word[] {
  let i = 0
  while (i < words.length) {
    const w = words[i]!.text
    if (/^[A-Za-z_]\w*=/.test(w) || PREFIXES.has(w)) i++
    else if (/^\$[\w:]+$/.test(w) && words[i + 1]?.text === '=') i += 2
    else if (w === 'timeout') {
      i++
      while (words[i]?.text.startsWith('-')) i += /^(-k|-s|--kill-after|--signal)$/.test(words[i]!.text) ? 2 : 1
      i++ // 시간
    } else break
  }
  return words.slice(i)
}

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

const CLIS: Record<string, (args: Word[]) => AgentCliCall | undefined> = { agy, claude, codex }

/** 명령에 든 AI CLI 비대화 실행(나온 순서). Codex가 감싼 powershell -Command·bash -lc는 안쪽을 본다 */
export function detectAgentClis(command: string, shell: ShellKind = 'posix', depth = 0): AgentCliCall[] {
  if (depth > 3 || !/agy|claude|codex/i.test(command)) return []
  const info = new Map<Word[], CommandInfo>()
  const commands = split(command, shell, info)
  const loop = commands.some((w) => /^(for|foreach|while|until)$/i.test(w[0]!.text))
  let previous = false // 바로 앞 명령이 AI CLI 호출
  const found = commands.flatMap((words) => {
    const [head, ...args] = strip(words)
    const calls = head ? callsOf(head, args, words) : []
    if (!previous && calls[0]) delete calls[0].after
    previous = calls.length === 1
    return calls
  })
  return loop ? found.map((c) => ({ ...c, loop })) : found

  function callsOf(head: Word, args: Word[], words: Word[]): AgentCliCall[] {
    const name = baseName(head.text)
    if (name === 'powershell' || name === 'pwsh') {
      const at = args.findIndex((a) => /^-(c|command)$/i.test(a.text))
      return at >= 0 ? detectAgentClis(args.slice(at + 1).map((a) => a.text).join(' '), 'powershell', depth + 1) : []
    }
    if (name === 'bash' || name === 'sh' || name === 'zsh') {
      const at = args.findIndex((a) => /^-\w*c$/.test(a.text))
      return at >= 0 && args[at + 1] ? detectAgentClis(args[at + 1]!.text, 'posix', depth + 1) : []
    }
    if (name === 'cmd') {
      const at = args.findIndex((a) => /^\/c$/i.test(a.text))
      return at >= 0 ? detectAgentClis(args.slice(at + 1).map((a) => a.text).join(' '), 'powershell', depth + 1) : []
    }
    const call = CLIS[name]?.(args)
    return call ? [{ ...call, ...info.get(words) }] : []
  }
}

/** 명령의 첫 AI CLI 실행(없으면 undefined) */
export function detectAgentCli(command: string, shell: ShellKind = 'posix'): AgentCliCall | undefined {
  return detectAgentClis(command, shell)[0]
}

/** 셸 도구(Bash·PowerShell)의 명령. 다른 도구면 undefined */
export function shellCommandOf(tool: string, input: unknown): string | undefined {
  if (tool !== 'Bash' && tool !== 'PowerShell') return undefined
  const command = (input as { command?: unknown } | null | undefined)?.command
  return typeof command === 'string' && command ? command : undefined
}

/** 어느 셸의 명령인지 모르는 곳(출력 해석기)에서 CLI 호출인지만 본다 */
export function callsAgentCli(command: string): boolean {
  return !!(detectAgentCli(command) ?? detectAgentCli(command, 'powershell'))
}

/** 도구 결과에서 CLI가 낸 글만 남긴다(셸·CLI가 덧붙인 종료 안내는 뺀다) */
export function cliOutputText(text: string): string {
  return text
    .replace(/\r\n/g, '\n')
    .replace(/^Duration: [^\n]*\n/, '')
    .replace(/^Command exited with code -?\d+\.\n+(Command output:\n)?/, '')
    .replace(/^Exit code -?\d+\n/, '')
    .replace(/\n+Shell cwd was reset to [^\n]*\s*$/, '')
    .replace(/\n+\[exited with code -?\d+\]\s*$/, '')
    .trim()
}
