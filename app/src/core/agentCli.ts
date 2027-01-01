/**
 * 셸 명령에서 다른 AI CLI의 비대화 실행(agy -p, codex exec, claude -p)을 알아낸다.
 * 따옴표·heredoc·주석 안의 언급은 명령이 아니다. 지시가 변수·파일·파이프라 글자로 알 수 없으면 prompt를 비운다(추측하지 않는다).
 * 역할(agent)은 --agent 값, 없으면 지시에 나온 agents/<이름>.md·.toml이 한 가지일 때 그 이름이다.
 */
import type { Provider } from '../shared/types'
import { CLIS } from './cliArgs'
import { splitCommands, stripPrefixes, type CommandMeta, type ShellKind, type Word } from './shellWords'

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

/** 실행 파일 경로에서 확장자를 뺀 이름(소문자) */
const baseName = (path: string): string => path.split(/[\\/]/).pop()!.toLowerCase().replace(/\.(exe|cmd|bat|ps1)$/, '')

/** 명령에 든 AI CLI 비대화 실행(나온 순서). Codex가 감싼 powershell -Command·bash -lc는 안쪽을 본다 */
export function detectAgentClis(command: string, shell: ShellKind = 'posix', depth = 0): AgentCliCall[] {
  if (depth > 3 || !/agy|claude|codex/i.test(command)) return []
  const info = new Map<Word[], CommandMeta>()
  const commands = splitCommands(command, shell, info)
  const loop = commands.some((w) => /^(for|foreach|while|until)$/i.test(w[0]!.text))
  let previous = false // 바로 앞 명령이 AI CLI 호출
  const found = commands.flatMap((words) => {
    const [head, ...args] = stripPrefixes(words)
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
