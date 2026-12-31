/**
 * 셸 명령 하나에 든 AI CLI 호출들에 그 출력을 나눠 준다. 지시와 답변을 잘못 짝짓는 것이 가장 나쁘고, 그다음이 실행된 서브를 지우는 것이라
 * 확실하지 않으면 비워 둔다. 호출마다 결과는 셋 중 하나다.
 * - failed: AI 세션이 시작되지 않았다는 증거가 있다(서브를 남기지 않는다)
 * - entries·raw: 그 호출의 도구·답변
 * - 빈 객체: 어느 출력이 그 호출의 것인지 알 수 없다(실행됐을 수 있어 서브는 남긴다)
 */
import type { Provider } from '../shared/types'
import type { AgentCliCall } from './agentCli'
import { readCliSessions, type CliEntry, type CliSession } from './cliOutput'

export interface CliOutcome {
  failed?: boolean
  entries?: CliEntry[]
  /** 그 세션이 받은 지시(agy 기록) */
  prompt?: string
  /** 호출 하나가 여러 번 실행됨(반복·재시도): 둘째부터의 세션 */
  more?: CliSession[]
  /** 해석하지 못한 출력 그대로. answer: 평문 호출이라 그 글이 답변(보고)이다 */
  raw?: string
  answer?: boolean
}

/** 세션이 시작되기 전에 CLI가 내는 오류의 첫 줄(agy 1.6.7, Claude Code 2.1.355, codex 0.172.0 실제 출력) */
const STARTUP_ERROR: Record<Provider, RegExp> = {
  antigravity: /^(error: unknown agent "|flags provided but not defined: |Error: authentication required\.|error: authentication failed|error: conversation "[^"]*" not found)/,
  claude: /^(error: unknown option '|No conversation found with session ID: |--agent '[^']*' not found\.|Not logged in · Please run \/login$)/,
  codex: /^(error: unexpected argument '|Not inside a trusted directory and --skip-git-repo-check|Error: Model provider `|Error: thread\/resume: )/
}
/** JSON 출력을 요청한 호출에서만 본다(평문 답변의 첫 줄과 겹칠 수 있다) */
const CODEX_OS_ERROR = /^Error: .*\(os error \d+\)$/
/** JSON 출력을 요청해도 JSON 없이 이 줄만 내는 시작 실패(claude의 이어 열기 실패는 stream-json이면 JSON도 낸다) */
const STDERR_ONLY: Record<Provider, RegExp> = {
  antigravity: /^flags provided but not defined: /,
  claude: /^(error: unknown option '|--agent '[^']*' not found\.|No conversation found with session ID: )/,
  codex: /^(error: unexpected argument '|Not inside a trusted directory and --skip-git-repo-check|Error: )/
}
/** 시작 오류에 이어지는 줄(사용법 등) */
const ERROR_FOLLOWUP = /^(\s|Usage|Available subcommands|For more information|\(Did you mean|tip:|error: authentication failed|exit \d+$)/

const lines = (text: string): string[] => text.split('\n').filter((l) => l.trim() && !/^(WARNING: |Reading additional input)/.test(l))

/** 출력 전체가 시작 오류뿐이다 */
function onlyStartupError(c: AgentCliCall, text: string): boolean {
  const [first, ...rest] = lines(text)
  if (first === undefined) return false
  const matches = STARTUP_ERROR[c.provider].test(first) || (!!c.events && c.provider === 'codex' && CODEX_OS_ERROR.test(first))
  return matches && rest.every((l) => ERROR_FOLLOWUP.test(l))
}

/** 출력 순서대로의 세션. JSON 없이 시작에 실패한 호출도 그 자리에 시작하지 않은 세션으로 둔다 */
function sessionsInOrder(provider: Provider, text: string, agyLog: (conversationId: string) => string | undefined): CliSession[] {
  const out: CliSession[] = []
  let part: string[] = []
  const flush = (): void => {
    out.push(...readCliSessions(provider, part.join('\n'), agyLog))
    part = []
  }
  for (const line of text.split('\n')) {
    // 같은 오류를 JSON에도 담았으면(result.errors) 그쪽으로 한 번만 센다
    if (!STDERR_ONLY[provider].test(line) || text.includes(JSON.stringify(line.trim()))) part.push(line)
    else {
      flush()
      out.push({ started: false, ok: false, entries: [] })
    }
  }
  flush()
  return out
}

const oneLine = (s: string): string => s.replace(/\s+/g, ' ').trim()
const samePrompt = (s: CliSession, c: AgentCliCall): boolean => s.prompt !== undefined && c.prompt !== undefined && oneLine(s.prompt) === oneLine(c.prompt)
/** 기록의 지시가 호출의 지시와 다르면 그 호출의 세션이 아니다 */
const mayBe = (s: CliSession, c: AgentCliCall): boolean => s.prompt === undefined || c.prompt === undefined || samePrompt(s, c)

/** JSON 줄(잘린 것 포함)과 알려진 안내 말고는 없다. 시작에 실패한 호출이 있었다면 그 오류가 평문으로 남는다 */
const onlyEvents = (text: string): boolean => lines(text).every((l) => /^\s*(\{"|\[\{")/.test(l))

/** calls[at]들에 세션을 나눈다(반환은 at 순서) */
function assign(calls: AgentCliCall[], at: number[], sessions: CliSession[], text: string): CliSession[][] {
  const mine = at.map((i) => calls[i]!)
  if (at.length === 1) {
    const matched = sessions.filter((s) => samePrompt(s, mine[0]!))
    // 지시가 같은 것이 있으면, 다른 지시의 세션은 앞서 만든 파일을 함께 출력한 것이다
    return [matched.length ? sessions.filter((s) => mayBe(s, mine[0]!)) : sessions]
  }
  const out: CliSession[][] = mine.map(() => [])
  const rest = sessions.filter((s) => {
    let k = mine.findIndex((c, i) => out[i]!.length === 0 && samePrompt(s, c))
    if (k < 0) k = mine.findIndex((c) => samePrompt(s, c))
    if (k >= 0) out[k]!.push(s)
    return k < 0
  })
  let free = mine.map((_, k) => k).filter((k) => out[k]!.length === 0)
  // 'a || b'·'a && b'에서 b가 돌지 않았으면 있는 세션은 a의 것이다. a의 출력이 도구 결과에 보이는 경우만 믿는다
  if (rest.length > 0 && rest.length < free.length) {
    const skips = (a: AgentCliCall, b: AgentCliCall): boolean =>
      !a.redirected &&
      // a의 실패가 보였을 상황인데 설명 안 되는 글이 하나도 없고 성공한 세션만 있다 / a가 시작에 실패했다
      ((b.after === '||' && !a.muted && rest.every((s) => s.ok) && onlyEvents(text)) || (b.after === '&&' && rest.every((s) => !s.started)))
    free = free.filter((k) => !(free.includes(k - 1) && at[k - 1] === at[k]! - 1 && skips(mine[k - 1]!, mine[k]!)))
  }
  // 파일로 보낸 것을 나중에 출력하면 순서가 바뀔 수 있다: 마지막 호출만 파일로 보냈을 때까지 순서를 믿는다
  const ordered = rest.length === free.length && free.every((k, i) => mayBe(rest[i]!, mine[k]!) && !mine[k]!.loop && (i === free.length - 1 || !mine[k]!.redirected))
  if (free.length === 1) out[free[0]!] = rest.filter((s) => mayBe(s, mine[free[0]!]!))
  else if (ordered) free.forEach((k, i) => out[k]!.push(rest[i]!))
  return out
}

/** text: 셸 도구의 출력(종료 안내를 뺀 것). agyLog: agy 대화 기록 */
export function cliOutcomes(calls: AgentCliCall[], text: string, agyLog: (conversationId: string) => string | undefined): CliOutcome[] {
  const only = calls.length === 1
  const out: CliOutcome[] = calls.map(() => ({}))
  const succeeded = calls.map(() => false)
  for (const provider of new Set(calls.filter((c) => c.events).map((c) => c.provider))) {
    const at = calls.flatMap((c, i) => (c.events && c.provider === provider ? [i] : []))
    const sessions = only ? readCliSessions(provider, text, agyLog) : sessionsInOrder(provider, text, agyLog)
    assign(calls, at, sessions, text).forEach((group, k) => {
      if (group.length === 0) return
      const [first, ...more] = group.filter((s) => s.started)
      succeeded[at[k]!] = group.some((s) => s.ok)
      out[at[k]!] = first ? { entries: first.entries, ...(first.prompt === undefined ? {} : { prompt: first.prompt }), ...(more.length ? { more } : {}) } : { failed: true }
    })
  }
  // 호출이 하나면 출력 전체가 그 호출의 것이다
  if (only && !out[0]!.failed && !out[0]!.entries?.length) {
    const failed = !out[0]!.entries && onlyStartupError(calls[0]!, text)
    out[0] = failed ? { failed } : { raw: text, answer: !calls[0]!.events }
  }
  // 앞 호출의 결과로 돌지 않은 것이 확실한 호출: 'a || b'의 a 성공, 'a && b'의 a 시작 실패
  calls.forEach((c, i) => {
    if (i === 0 || Object.keys(out[i]!).length > 0) return
    if (c.after === '||' && succeeded[i - 1]) {
      out[i] = { failed: true }
      succeeded[i] = true
    } else if (c.after === '&&' && out[i - 1]!.failed && !succeeded[i - 1]) out[i] = { failed: true }
  })
  return out
}
