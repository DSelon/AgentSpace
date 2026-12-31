import { describe, expect, it } from 'vitest'
import { detectAgentCli } from './agentCli'
import { readCliSessions, type CliEntry } from './cliOutput'

// 출력 모양은 실제 CLI로 수집한 것을 줄였다: agy 1.6.7, codex 0.172.0, Claude Code 2.1.355(codex·claude는 가짜 API 서버)
const ID = '8cff9183-71e3-4d52-88a9-1f499040c3e3'
const lines = (...o: object[]) => o.map((x) => JSON.stringify(x)).join('\n')
const step = (n: number, type: string, extra: object) => ({ step_index: n, state: 'DONE', step_type: type, ...extra })
const agyStream = lines(
  { event: 'init', conversation_id: ID, init: { model: 'gemini-helium-medium', cwd: 'C:\\work', tools: ['read_file'] } },
  { event: 'step_update', step_update: { conversation_id: ID, ...step(2, 'tool', { tool_name: 'read_file' }) } },
  { event: 'step_update', step_update: { conversation_id: ID, ...step(5, 'agent_response', { text_delta: 'PASS\n' }) } },
  { event: 'step_update', step_update: { conversation_id: ID, ...step(5, 'agent_response', { text_delta: '- 근거' }) } },
  { event: 'result', result: { conversation_id: ID, status: 'SUCCESS', response: 'PASS\n- 근거\n' } }
)
const transcript = lines(
  { step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', content: '이전 지시' },
  { step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', content: '이전 답변' },
  { step_index: 2, source: 'USER_EXPLICIT', type: 'USER_INPUT', content: '<USER_REQUEST>\n검수' },
  { step_index: 3, source: 'MODEL', type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'read_file', args: { Path: 'C:\\work\\README.md' } }, { name: 'run_command', args: { CommandLine: 'npm test' } }] },
  { step_index: 4, source: 'MODEL', type: 'GENERIC', content: 'Created At: x' },
  { step_index: 5, source: 'MODEL', type: 'PLANNER_RESPONSE', content: 'PASS\n- 근거' }
)
/** 사진의 모양: 셸 잡음 뒤에 stream-json */
const noisy = `/tmp/tmp.abc\nexit 0\n   0 /tmp/tmp.abc/err.txt\n7884 /tmp/tmp.abc/out.jsonl\n${agyStream}`

const readCliOutput = (...args: Parameters<typeof readCliSessions>): CliEntry[] | undefined => {
  const sessions = readCliSessions(...args)
  return sessions.length ? sessions.flatMap((s) => s.entries) : undefined
}
const brief = (e: CliEntry[] | undefined) => e?.map((x) => (x.kind === 'tool' ? [x.name, x.summary] : ['답변', x.text]))
const tools = [['Read', 'C:\\work\\README.md'], ['Bash', 'npm test'], ['답변', 'PASS\n- 근거']]

describe('agy', () => {
  const log = (id: string) => (id === ID ? transcript : undefined)

  it('셸 잡음이 섞인 stream-json: 기록의 마지막 입력 뒤 도구와 답변', () => {
    expect(brief(readCliOutput('antigravity', noisy, log))).toEqual(tools)
  })

  it('json과 잘린 미리보기도 conversation_id로 기록을 읽는다', () => {
    const json = JSON.stringify({ conversation_id: ID, status: 'SUCCESS', response: 'PASS\n- 근거\n' })
    expect(brief(readCliOutput('antigravity', `exit 0\n${json}`, log))).toEqual(tools)
    for (const cut of [json.slice(0, 80), agyStream.slice(0, 120)]) expect(brief(readCliOutput('antigravity', `<persisted-output>\nPreview (first 2KB):\n${cut}\n...`, log))).toEqual(tools)
  })

  it('기록을 못 읽으면 stdout의 response, result가 잘렸으면 text_delta', () => {
    const none = () => undefined
    expect(brief(readCliOutput('antigravity', noisy, none))).toEqual([['답변', 'PASS\n- 근거']])
    expect(brief(readCliOutput('antigravity', noisy.split('\n').slice(0, -1).join('\n'), none))).toEqual([['답변', 'PASS\n- 근거']])
  })

  it('transcript.jsonl의 한 번 더 감싼 문자열 인자를 푼다', () => {
    const wrapped = lines({ type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'read_file', args: { Path: '"C:\\\\work\\\\README.md"' } }] })
    expect(brief(readCliOutput('antigravity', noisy, () => wrapped))?.[0]).toEqual(['Read', 'C:\\work\\README.md'])
  })

  it('이벤트 출력이 아니면 undefined', () => {
    expect(readCliOutput('antigravity', `exit 0\n답변입니다 {"conversation_id":"x"}`, log)).toBeUndefined()
  })
})

describe('codex exec --json', () => {
  const item = (type: string, extra: object) => ({ type: 'item.completed', item: { id: 'item', type, ...extra } })
  it('명령·파일 변경·MCP·웹 검색은 도구, agent_message는 답변이다', () => {
    const out = `Reading additional input from stdin...\n${lines(
      { type: 'thread.started', thread_id: 't' },
      { type: 'turn.started' },
      item('agent_message', { text: '먼저 봅니다' }),
      { type: 'item.started', item: { type: 'command_execution', command: 'echo x', status: 'in_progress' } },
      item('command_execution', { command: 'echo x', aggregated_output: 'x\r\n', exit_code: 0, status: 'completed' }),
      item('file_change', { changes: [{ path: 'C:\\work\\note.txt', kind: 'add' }], status: 'completed' }),
      item('mcp_tool_call', { server: 'agentspace', tool: 'send_to_agent', arguments: { to: 'peer' } }),
      item('web_search', { query: 'Q', action: { type: 'search', query: 'Q' } }),
      item('agent_message', { text: '끝\n{"type":"item.completed","quoted":true}' }),
      { type: 'turn.completed', usage: {} }
    )}`
    const entries = readCliOutput('codex', out, () => undefined)
    expect(brief(entries)).toEqual([['답변', '먼저 봅니다'], ['Bash', 'echo x'], ['apply_patch', 'C:\\work\\note.txt'], ['agentspace.send_to_agent', '{"to":"peer"}'], ['WebSearch', 'Q'], ['답변', '끝\n{"type":"item.completed","quoted":true}']])
    expect(entries![2]).toMatchObject({ input: { changes: [{ path: 'C:\\work\\note.txt', kind: 'add' }] } })
  })

  it('실패한 턴은 오류 문구가 답변이고, 뽑을 것이 없으면 빈 목록(원문을 보인다)', () => {
    expect(brief(readCliOutput('codex', lines({ type: 'turn.failed', error: { message: '실패' } }), () => undefined))).toEqual([['답변', '실패']])
    expect(readCliOutput('codex', lines({ type: 'thread.started' }), () => undefined)).toEqual([])
  })
})

describe('claude -p', () => {
  const msg = (type: string, content: unknown[], parent: string | null = null) => ({ type, message: { role: type, content }, parent_tool_use_id: parent })
  const use = (name: string, input: object) => ({ type: 'tool_use', id: `id-${name}`, name, input })
  const text = (t: string) => ({ type: 'text', text: t })
  const result = { type: 'result', subtype: 'success', is_error: false, result: 'CLAUDE-FINAL' }

  it('stream-json: 하위 서브의 메시지는 빼고 도구와 답변, result는 한 번만', () => {
    const out = lines(
      { type: 'system', subtype: 'init', session_id: 's' },
      msg('assistant', [use('Bash', { command: 'echo CLAUDE-SHELL' })]),
      msg('user', [{ type: 'tool_result', tool_use_id: 'id-Bash', content: 'CLAUDE-SHELL' }]),
      msg('assistant', [use('Agent', { prompt: 'TASK-SUB' })]),
      msg('assistant', [use('Bash', { command: 'echo SUB-SHELL' }), text('SUB-DONE')], 'id-Agent'),
      msg('assistant', [text('CLAUDE-FINAL')]),
      result
    )
    expect(brief(readCliOutput('claude', out, () => undefined))).toEqual([['Bash', 'echo CLAUDE-SHELL'], ['Agent', '{"prompt":"TASK-SUB"}'], ['답변', 'CLAUDE-FINAL']])
  })

  it('json: result', () => {
    expect(brief(readCliOutput('claude', lines(result), () => undefined))).toEqual([['답변', 'CLAUDE-FINAL']])
  })
})

it('JSON 출력을 요청한 호출만 events다', () => {
  const events = (c: string) => !!detectAgentCli(c)?.events
  expect(['agy -p x --output-format json', 'agy --output-format=stream-json -p x', 'claude -p x --output-format stream-json --verbose', 'codex exec --json x'].map(events)).toEqual([true, true, true, true])
  expect(['agy -p x', 'claude -p x --output-format text', 'codex exec x'].map(events)).toEqual([false, false, false])
})
