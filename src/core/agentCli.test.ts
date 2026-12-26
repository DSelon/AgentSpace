import { describe, expect, it } from 'vitest'
import { cliOutputText, detectAgentCli } from './agentCli'

/** codex 0.172가 Windows에서 실제로 보낸 commandExecution.command의 감싼 모양 */
const PS = '"C:\\\\WINDOWS\\\\System32\\\\WindowsPowerShell\\\\v1.0\\\\powershell.exe" -Command '

describe('detectAgentCli', () => {
  it('Claude Bash에서 실제로 쓴 agy 호출', () => {
    expect(detectAgentCli('d=$(mktemp -d) && cd "$d" && agy -p "Say hello in one word." --model gemini-helium-high --mode plan --print-timeout 90s 2>&1')).toEqual({ provider: 'antigravity', prompt: 'Say hello in one word.', model: 'gemini-helium-high' })
  })

  it('Codex가 powershell -Command로 감싼 명령(작은따옴표·큰따옴표 모두)', () => {
    expect(detectAgentCli(`${PS}'agy -p "Say hello in one word." --model gemini-helium-high --mode plan --print-timeout 90s 2>&1'`)).toEqual({ provider: 'antigravity', prompt: 'Say hello in one word.', model: 'gemini-helium-high' })
    expect(detectAgentCli(`${PS}"claude -p 'FAIL this one' --model haiku"`)).toEqual({ provider: 'claude', prompt: 'FAIL this one', model: 'haiku' })
    expect(detectAgentCli(`${PS}"codex exec 'SLOW job'"`)).toEqual({ provider: 'codex', prompt: 'SLOW job' })
    expect(detectAgentCli(`${PS}'echo "agy -p not a call"; agy --help'`)).toBeUndefined()
  })

  it.each([
    ['codex exec -m gpt-6-luna "do it"', { provider: 'codex', prompt: 'do it', model: 'gpt-6-luna' }],
    ['codex --sandbox read-only exec --skip-git-repo-check -c a=b "do it" < /dev/null', { provider: 'codex', prompt: 'do it' }],
    ['timeout 90 claude --print --allowedTools Read Grep -p "look"', { provider: 'claude', prompt: 'look' }],
    ['claude -p --model opus --output-format json "look" | jq .result', { provider: 'claude', prompt: 'look', model: 'opus' }],
    ['ANTHROPIC_LOG=1 claude.exe -p=1 --print "x"', { provider: 'claude', prompt: 'x' }],
    ['out=$(agy --print "inner" 2>&1)', { provider: 'antigravity', prompt: 'inner' }],
    ['bash -lc "agy --prompt=\'hi there\'"', { provider: 'antigravity', prompt: 'hi there' }]
  ])('%s', (command, expected) => {
    expect(detectAgentCli(command)).toEqual(expected)
  })

  it('PowerShell의 호출 연산자와 here-string', () => {
    expect(detectAgentCli('& "C:\\Users\\a\\AppData\\Local\\agy\\bin\\agy.exe" -p "hi"', 'powershell')).toEqual({ provider: 'antigravity', prompt: 'hi' })
    expect(detectAgentCli("claude -p @'\nline one\nline two\n'@", 'powershell')).toEqual({ provider: 'claude', prompt: 'line one\nline two' })
  })

  it.each(['claude -p "$PROMPT"', 'claude -p "$(cat task.md)"', 'cat task.md | claude -p', 'codex exec - < task.md', 'agy -p "$(cat <<\'EOF\'\nagy -p x\nEOF\n)"'])('지시를 알 수 없으면 prompt 없이: %s', (command) => {
    expect(detectAgentCli(command)).toBeDefined()
    expect(detectAgentCli(command)!.prompt).toBeUndefined()
  })

  it.each([
    'agy --help',
    'agy models',
    'claude --version',
    'codex exec --help',
    'codex login status',
    'claude mcp list',
    'grep "agy -p" notes.md',
    'echo \'claude -p "x"\'',
    'git commit -m "codex exec 설명"',
    'cat > run.sh <<\'EOF\'\nagy -p "x"\nEOF\nchmod +x run.sh',
    'ls # agy -p "x"',
    'npm run build'
  ])('호출이 아니다: %s', (command) => {
    expect(detectAgentCli(command)).toBeUndefined()
  })

  it('$( ) 안 heredoc의 따옴표·괄호 뒤의 호출도 찾는다', () => {
    const command = 'msg="$(cat <<\'EOF\'\nit\'s (1) 2)\nEOF\n)"\nagy -p "after heredoc"'
    expect(detectAgentCli(command)).toEqual({ provider: 'antigravity', prompt: 'after heredoc' })
  })

  it('셸·CLI가 덧붙인 종료 안내를 뺀다', () => {
    expect(cliOutputText('agy-STUB-ANSWER\nShell cwd was reset to C:\\proj')).toBe('agy-STUB-ANSWER')
    expect(cliOutputText('Exit code 3\ncodex-STUB-ERROR')).toBe('codex-STUB-ERROR')
    expect(cliOutputText('Duration: 25s\nCommand exited with code 0.\n\nCommand output:\ncodex-STUB-ANSWER\r\n')).toBe('codex-STUB-ANSWER')
    expect(cliOutputText('claude-STUB-ANSWER\n\n[exited with code 0]\n')).toBe('claude-STUB-ANSWER')
  })
})
