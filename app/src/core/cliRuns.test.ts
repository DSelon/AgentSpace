import { describe, expect, it } from 'vitest'
import { detectAgentClis } from './agentCli'
import { cliOutcomes } from './cliRuns'

// 출력은 agy 1.6.7, Claude Code 2.1.355, codex 0.172.0의 실제 출력을 줄였다(임시 홈·가짜 API)
const none = () => undefined
const outcomes = (command: string, output: string, log: (id: string) => string | undefined = none) => cliOutcomes(detectAgentClis(command), output, log)
const brief = (command: string, output: string, log?: (id: string) => string | undefined) =>
  outcomes(command, output, log).map((o) => (o.failed ? 'failed' : o.entries ? o.entries.map((e) => (e.kind === 'tool' ? e.name : e.text)).join(',') : o.raw !== undefined ? `raw${o.answer ? ':answer' : ''}` : 'unknown'))

const agyFail = (error: string, id = '') => JSON.stringify({ conversation_id: id, status: 'ERROR', response: '', error, duration_seconds: 0.01, num_turns: 0 })

describe('AI 세션이 시작되지 않은 호출', () => {
  it.each([
    ['agy -p x --output-format json', agyFail('unknown agent "nope" (no custom agents are available)')],
    ['agy -p x --output-format json', agyFail('authentication failed or timed out')],
    ['agy -p x --output-format json', agyFail('conversation "00000000-0000-0000-0000-000000000000" not found', '00000000-0000-0000-0000-000000000000')],
    ['agy -p x --output-format stream-json 2>&1', `{"event":"result","result":${agyFail('x')}}`],
    ['agy -p x --nope --output-format json 2>&1', 'flags provided but not defined: -nope\nUsage of agy:'],
    ['agy -p x --agent nope 2>&1', 'error: unknown agent "nope" (no custom agents are available)'],
    ['agy -p x 2>&1', "Error: authentication required. Run 'agy login' or 'agy' to log in, then retry.\nerror: authentication failed or timed out"],
    ['claude -p x --nope 2>&1', "error: unknown option '--nope'\n(Did you mean --name?)"],
    ['claude -p x --agent nope 2>&1', "--agent 'nope' not found. Available agents: claude, Explore"],
    ['claude -p x --resume id 2>&1', 'No conversation found with session ID: id'],
    ['claude -p x', 'Not logged in · Please run /login'],
    ['claude -p x --output-format json', '{"type":"result","subtype":"success","is_error":true,"api_error":"no_credential","result":"Not logged in · Please run /login"}'],
    ['claude -p x --output-format stream-json --verbose', '{"type":"system","subtype":"init"}\n{"type":"assistant","message":{"content":[{"type":"text","text":"Not logged in · Please run /login"}]},"api_error":"no_credential"}\n{"type":"result","subtype":"success","is_error":true,"result":"Not logged in · Please run /login"}'],
    ['claude -p x --resume id --output-format stream-json --verbose', '{"type":"result","subtype":"error_during_execution","is_error":true,"num_turns":0,"startup_failure_reason":"resume_target_not_found"}'],
    ['codex exec --nope x 2>&1', "WARNING: proceeding, even though we could not create PATH aliases\nerror: unexpected argument '--nope' found"],
    ['codex exec x 2>&1', 'Reading additional input from stdin...\nNot inside a trusted directory and --skip-git-repo-check was not specified.'],
    ['codex exec --json -c model_provider=nope x 2>&1', 'Error: Model provider `nope` not found'],
    ['codex exec --json -C Z:/nope x 2>&1', 'Error: 지정된 경로를 찾을 수 없습니다. (os error 3)'],
    ['codex exec --json resume id x 2>&1', 'Error: thread/resume: thread/resume failed: no rollout found for thread id id (code -32600)']
  ])('%s → 실패: %s', (command, output) => {
    expect(brief(command, output)).toEqual(['failed'])
  })

  it('세션이 시작된 뒤의 실패는 서브를 남긴다', () => {
    expect(brief('claude -p x --output-format json', '{"type":"result","subtype":"success","is_error":true,"api_error_status":400,"result":"API Error: 400 FAKE"}')).toEqual(['API Error: 400 FAKE'])
    expect(brief('claude -p x 2>&1', 'API Error: 400 FAKE')).toEqual(['raw:answer'])
    expect(brief('codex exec --json x', '{"type":"thread.started","thread_id":"t"}\n{"type":"turn.failed","error":{"message":"Missing environment variable: `FAKE_KEY`."}}')).toEqual(['Missing environment variable: `FAKE_KEY`.'])
    expect(brief('codex exec x 2>&1', 'OpenAI Codex v0.172.0\nuser\nx\nERROR: stream disconnected')).toEqual(['raw:answer'])
    // 답변이 오류 문구를 인용해도 첫 줄이 아니면 평문 답변이다
    expect(brief('agy -p x', '원인은 다음입니다.\nerror: unknown agent "x"')).toEqual(['raw:answer'])
  })
})

describe('한 명령의 여러 호출', () => {
  const ID = 'ac232fef-a96e-4cc9-ac26-6af0b6f4a2dd'
  // 실제 기록의 모양: 첫 호출은 시작 실패(json, cut), 둘째는 stream-json을 파일로 보낸 뒤 cut·tail
  const command = `agy -p '한 단어로 답하세요: 확인' --agent reviewer --output-format json < /dev/null 2>&1 | cut -c1-600\necho ----; agy -p '검수해 주세요.\n보고 내용' --output-format stream-json > "$T/r2.jsonl" 2> "$T/r2.err"; echo "exit $?"; cut -c1-90 "$T/r2.jsonl"; tail -1 "$T/r2.jsonl"`
  const output = [
    agyFail('unknown agent "reviewer" (no custom agents are available)'),
    '----',
    'exit 0',
    `{"event":"init","conversation_id":"${ID}","init":{"model":"gemini-he`,
    `{"event":"result","result":{"conversation_id":"${ID}","status":"SUCCESS","response":"PASS","num_turns":1}}`
  ].join('\n')
  const log = () => [
    { type: 'USER_INPUT', content: '<USER_REQUEST>\n검수해 주세요.\n보고 내용\n</USER_REQUEST>' },
    { type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'read_file', args: { Path: 'a' } }] },
    { type: 'PLANNER_RESPONSE', content: 'PASS' }
  ].map((s) => JSON.stringify(s)).join('\n')

  it('실패한 호출과 성공한 호출을 가린다(기록이 있든 없든)', () => {
    expect(brief(command, output, log)).toEqual(['failed', 'Read,PASS'])
    expect(brief(command, output)).toEqual(['failed', 'PASS'])
  })

  it('지시가 같은 세션을 먼저 짝짓는다(출력 순서가 호출 순서와 달라도)', () => {
    const id = (n: number) => `${n}0000000-0000-0000-0000-000000000000`
    const res = (n: number) => JSON.stringify({ conversation_id: id(n), status: 'SUCCESS', response: `R${n}`, num_turns: 1 })
    const logs = (i: string) => [{ type: 'USER_INPUT', content: `<USER_REQUEST>\n${i === id(1) ? 'ONE' : 'TWO'}\n</USER_REQUEST>` }, { type: 'PLANNER_RESPONSE', content: i === id(1) ? 'R1' : 'R2' }].map((s) => JSON.stringify(s)).join('\n')
    expect(brief('agy -p ONE --output-format json >a; agy -p TWO --output-format json; cat a', `${res(2)}\n${res(1)}`, logs)).toEqual(['R1', 'R2'])
  })

  it('출력이 모자라면 파일로 보낸 호출을 빼고 짝짓고, 그래도 알 수 없으면 비운다', () => {
    const one = '{"type":"thread.started","thread_id":"t"}\n{"type":"item.completed","item":{"type":"agent_message","text":"A"}}'
    expect(brief('codex exec --json x >f; codex exec --json y', one)).toEqual(['unknown', 'unknown'])
    expect(brief('agy -p x; agy -p y', '답')).toEqual(['unknown', 'unknown'])
  })

  it('명령의 모든 호출을 찾고 파일로 보낸 것을 표시한다', () => {
    expect(detectAgentClis('a=1; codex exec x > out.txt 2>&1 && claude -p y 2>err | cat; bash -lc "agy -p z"').map((c) => [c.provider, c.redirected ?? false])).toEqual([['codex', true], ['claude', true], ['antigravity', false]])
  })
})

describe('짝을 잘못 짓지 않는다', () => {
  const codex = (text: string, id = text) => `{"type":"thread.started","thread_id":"${id}"}\n{"type":"item.completed","item":{"type":"agent_message","text":"${text}"}}\n{"type":"turn.completed"}`
  const agyOk = (n: number, response: string) => JSON.stringify({ conversation_id: `${n}0000000-0000-0000-0000-000000000000`, status: 'SUCCESS', response, num_turns: 1 })
  const claudeOk = (id: string, result: string) => `{"type":"result","subtype":"success","is_error":false,"session_id":"${id}","result":"${result}"}`

  it.each([
    ['codex exec --json -C Z:/nope "ONE" || codex exec --json "TWO" > r2.jsonl; cat r2.jsonl', `Error: 지정된 경로를 찾을 수 없습니다. (os error 3)\n${codex('A2')}`],
    ['claude -p "ONE" --agent nope --output-format json || claude -p "TWO" --output-format json > r2.jsonl; cat r2.jsonl', `--agent 'nope' not found. Available agents: claude\n${claudeOk('s', 'A2')}`],
    ['agy -p "ONE" --nope --output-format json || agy -p "TWO" --output-format json > r2.jsonl; cat r2.jsonl', `flags provided but not defined: -nope\nUsage of agy:\n  --add-dir  x\n${agyOk(2, 'A2')}`]
  ])('앞 호출의 stderr 시작 실패 뒤 파일로 보낸 호출: %s', (command, output) => {
    expect(brief(command, output)).toEqual(['failed', 'A2'])
  })

  it('파일로 보낸 것이 마지막이 아니면 순서를 믿지 않고 비운다', () => {
    expect(brief('codex exec --json a >a; codex exec --json b; cat a', `${codex('B')}\n${codex('A')}`)).toEqual(['unknown', 'unknown'])
    expect(brief('x=$(codex exec --json a); codex exec --json b; echo "$x"', `${codex('B')}\n${codex('A')}`)).toEqual(['unknown', 'unknown'])
    expect(brief('for p in a; do codex exec --json "$p"; done; codex exec --json z', `${codex('B')}\n${codex('A')}`)).toEqual(['unknown', 'unknown'])
  })

  it('잘려서 같아 보이는 시작 실패 두 줄은 두 호출의 것이다', () => {
    const cut = agyFail('unknown agent "nope" (no custom agents are available)').slice(0, 90)
    expect(brief('agy -p A --agent nope --output-format json | cut -c1-90; agy -p B --agent nope --output-format json | cut -c1-90', `${cut}\n${cut}`)).toEqual(['failed', 'failed'])
  })

  it('평문 답변이 오류 문구로 시작해도 뒤에 다른 글이 있으면 답변이다', () => {
    expect(brief('codex exec x 2>/dev/null', 'Error: cannot open (os error 2)')).toEqual(['raw:answer'])
    expect(brief('codex exec x', "error: unexpected argument 'x' 는 이런 뜻입니다.\n자세히 설명하면")).toEqual(['raw:answer'])
  })

  it('a || b: a의 성공 증거가 있으면 b는 지우고, a의 오류가 보이거나 안 보일 수 있으면 남긴다', () => {
    expect(brief('codex exec --json x || codex exec --json x', codex('A'))).toEqual(['A', 'failed'])
    expect(brief('codex exec --json x || codex exec --json y || codex exec --json z', codex('A'))).toEqual(['A', 'failed', 'failed'])
    expect(brief('codex exec --json x 2>/dev/null || codex exec --json y', codex('A'))).toEqual(['unknown', 'unknown'])
    expect(brief('codex exec --json x || codex exec --json y', `Error: something\n${codex('A')}`)).not.toContain('A,failed')
    expect(brief('codex exec x || codex exec y', '답')).toEqual(['unknown', 'unknown'])
    const log = () => '{"type":"USER_INPUT","content":"<USER_REQUEST>\\nONE\\n</USER_REQUEST>"}\n{"type":"PLANNER_RESPONSE","content":"A1"}'
    expect(brief('agy -p ONE --output-format json 2>/dev/null || agy -p TWO --output-format json', agyOk(1, 'A1'), log)).toEqual(['A1', 'failed'])
  })

  it('a && b: a가 시작에 실패하면 b는 돌지 않았다. 파이프로 종료 코드가 가려지면 남긴다', () => {
    expect(brief('agy -p a --agent nope --output-format json && agy -p b --output-format json', agyFail('unknown agent'))).toEqual(['failed', 'failed'])
    expect(brief('agy -p a --agent nope --output-format json | cut -c1-600 && agy -p b >f', agyFail('unknown agent'))).not.toEqual(['failed', 'failed'])
  })

  it('호출 하나가 여러 번 돌면 세션 수만큼 나누고, 같은 실행을 두 번 출력한 것은 하나다', () => {
    const [loop] = outcomes('for p in a b; do codex exec --json "$p"; done', `${codex('A')}\n${codex('B')}`)
    expect([loop!.entries, loop!.more?.map((s) => s.entries)]).toEqual([[{ kind: 'assistant', text: 'A' }], [[{ kind: 'assistant', text: 'B' }]]])
    const [twice] = outcomes('codex exec --json x >f; head -1 f; cat f; cat f', `{"type":"thread.started","thread_id":"A"}\n${codex('A')}\n${codex('A')}`)
    expect([twice!.entries?.length, twice!.more]).toEqual([1, undefined])
    const logs = (i: string) => [{ type: 'USER_INPUT', content: `<USER_REQUEST>\nP${i[0]}\n</USER_REQUEST>` }, { type: 'PLANNER_RESPONSE', content: `R${i[0]}` }].map((s) => JSON.stringify(s)).join('\n')
    const [agy] = outcomes('for p in P1 P2; do agy -p "$p" --output-format json; done', `${agyOk(1, 'R1')}\n${agyOk(2, 'R2')}`, logs)
    expect([agy!.prompt, agy!.more?.map((s) => s.prompt)]).toEqual(['P1', ['P2']])
  })
})

describe("'a || b'는 긍정 증거가 있을 때만 b를 지운다", () => {
  const ok = (id: string, result: string) => `{"type":"result","subtype":"success","is_error":false,"session_id":"${id}","result":"${result}"}`
  const command = 'claude -p "ONE" --resume 00000000-0000-0000-0000-000000000000 --output-format json || claude -p "TWO" --output-format json'
  // 실제 출력(Claude Code 2.1.355)
  const missing = 'No conversation found with session ID: 00000000-0000-0000-0000-000000000000'

  it('이어 열기에 실패한 a는 지우고 답변은 b에 붙는다', () => {
    expect(brief(command, `${missing}\n${ok('s', 'A2')}`)).toEqual(['failed', 'A2'])
    // stream-json은 같은 오류를 JSON에도 담는다: 한 번만 센다
    const json = `{"type":"result","subtype":"error_during_execution","is_error":true,"session_id":"r","errors":["${missing}"],"startup_failure_reason":"resume_target_not_found"}`
    expect(brief(command.replaceAll('json', 'stream-json'), `${json}\n${missing}\n${ok('s', 'A2')}`)).toEqual(['failed', 'A2'])
  })

  it('처음 보는 오류 문구나 다른 평문 줄이 있으면 둘 다 남기고 비운다', () => {
    expect(brief(command, `무언가 잘못되었습니다\n${ok('s', 'A2')}`)).toEqual(['unknown', 'unknown'])
    expect(brief('codex exec --json a || codex exec --json b', 'Cannot reach the thing.\n{"type":"thread.started","thread_id":"t"}\n{"type":"item.completed","item":{"type":"agent_message","text":"B"}}\n{"type":"turn.completed"}')).toEqual(['unknown', 'unknown'])
  })

  it('JSON과 알려진 안내뿐이면 b는 돌지 않았다', () => {
    expect(brief('claude -p a --output-format json || claude -p b --output-format json', `WARNING: x\n${ok('s', 'A1')}`)).toEqual(['A1', 'failed'])
  })
})
