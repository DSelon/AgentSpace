import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { fakeSession } from './testing/fakeSession'

// 메시지 모양은 Claude Code가 실제로 보낸 것(가짜 API·가짜 CLI로 수집)
const assistant = (content: unknown[], parent: string | null = null) => ({ type: 'assistant', message: { role: 'assistant', content }, parent_tool_use_id: parent })
const bash = (id: string, command: string, extra: object = {}) => ({ type: 'tool_use', id, name: 'Bash', input: { command, ...extra } })
const result = (id: string, content: string, run: unknown, isError = false) => ({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, is_error: isError }] }, parent_tool_use_id: null, tool_use_result: run })
const sys = (subtype: string, extra: object) => ({ type: 'system', subtype, ...extra })

const done = { type: 'result', subtype: 'success', is_error: false, result: 'main done' }

function setup() {
  const f = fakeSession()
  const subs = () => f.mgr.metas('p')[0]!.subagents
  const talk = (of: string) => f.mgr.items(of).map((i) => [i.kind, i.text, i.from])
  return { ...f, subs, talk }
}

describe('셸에서 부른 다른 AI를 서브로 표시', () => {
  it('지시·응답·AI·모델이 보이고 실패·성공이 상태에 반영된다. Bash 도구 줄은 그대로다', async () => {
    const { mgr, subs, talk, run } = setup()
    const states: string[][] = []
    await run([
      assistant([bash('toolu_1', 'd=$(mktemp -d) && cd "$d" && agy -p "Say hello in one word." --model gemini-helium-high --mode plan 2>&1')]),
      assistant([bash('toolu_2', 'codex exec -m gpt-6-luna "FAIL this one"')]),
      () => void states.push(subs().map((s) => s.status)),
      result('toolu_1', 'agy-STUB-ANSWER', { stdout: 'agy-STUB-ANSWER', stderr: '' }),
      result('toolu_2', 'Exit code 3\ncodex-STUB-ERROR', 'Error: Exit code 3\ncodex-STUB-ERROR', true),
      done
    ])
    expect(states).toEqual([['running', 'running']])
    expect(subs().map((s) => [s.type, s.provider, s.model, s.status])).toEqual([['Antigravity', 'antigravity', 'gemini-helium-high', 'completed'], ['Codex', 'codex', 'gpt-6-luna', 'failed']])
    expect(talk('cli-toolu_1')).toEqual([['peer', 'Say hello in one word.', 'A'], ['tool', 'A', undefined]])
    expect(mgr.items('cli-toolu_1').at(-1)).toMatchObject({ tool: 'send_message', input: { Recipient: 'A', Message: 'agy-STUB-ANSWER' } })
    expect(talk('cli-toolu_2').map((i) => i[0])).toEqual(['peer', 'tool'])
    expect(mgr.items('cli-toolu_2').at(-1)).toMatchObject({ tool: 'send_message', input: { target: 'A', message: 'codex-STUB-ERROR' } })
    expect(mgr.items('a').filter((i) => i.tool === 'Bash')).toHaveLength(2)
  })

  it('지시에서 역할을 알면 그 이름, 모르면 AI 이름이다', async () => {
    const { subs, run } = setup()
    await run([
      assistant([bash('toolu_1', 'agy -p "workflow/agents/reviewer.md를 읽고 검수하세요." --model gemini-helium-medium')]),
      assistant([bash('toolu_2', 'claude --agent worker -p "do it"')]),
      assistant([bash('toolu_3', 'codex exec "do it"')]),
      done
    ])
    expect(subs().map((s) => [s.type, s.provider])).toEqual([['reviewer', 'antigravity'], ['worker', 'claude'], ['Codex', 'codex']])
  })

  it('중첩: 메인 → orchestrator → [worker, agy reviewer]의 이름·상위', async () => {
    const { subs, talk, run } = setup()
    const call = (id: string, type: string) => ({ type: 'tool_use', id, name: 'Agent', input: { description: `${type} task`, prompt: `TASK-${type}`, subagent_type: type, run_in_background: false } })
    const started = (id: string, taskId: string, type: string, extra: object = {}) => sys('task_started', { task_id: taskId, tool_use_id: id, description: `${type} task`, subagent_type: type, is_backgrounded: false, task_type: 'local_agent', ...extra })
    await run([
      assistant([call('toolu_orch', 'orchestrator')]),
      started('toolu_orch', 'o1', 'orchestrator'),
      assistant([call('toolu_worker', 'worker')], 'toolu_orch'),
      started('toolu_worker', 'w1', 'worker', { parent_task_id: 'o1' }),
      assistant([bash('toolu_agy', 'agy -p "workflow/agents/reviewer.md를 읽고" --model gemini-helium-medium')], 'toolu_orch'),
      done
    ])
    const name = (id?: string) => subs().find((s) => s.id === id)?.type
    expect(subs().map((s) => [s.type, name(s.parentId), s.provider])).toEqual([['orchestrator', undefined, undefined], ['worker', 'orchestrator', undefined], ['reviewer', 'orchestrator', 'antigravity']])
    expect(talk('cli-toolu_agy')).toEqual([['peer', 'workflow/agents/reviewer.md를 읽고', 'orchestrator']])
  })

  it('백그라운드 Bash는 턴이 끝나도 작업이 끝날 때까지 작업 중이고, 끝나면 출력 파일을 보인다', async () => {
    const { mgr, subs, talk, run } = setup()
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cli-bg-')), 'task.output')
    fs.writeFileSync(file, 'claude-STUB-ANSWER\n\n[exited with code 0]\n')
    const states: string[][] = []
    const look = () => void states.push(subs().map((s) => s.status))
    await run([
      assistant([bash('toolu_7', 'claude -p "SLOW background job" --model haiku', { run_in_background: true })]),
      result('toolu_7', 'Command running in background with ID: ba1o09pof.', { stdout: '', stderr: '', backgroundTaskId: 'ba1o09pof' }),
      done,
      look,
      sys('task_updated', { task_id: 'ba1o09pof', patch: { status: 'completed' } }),
      sys('task_notification', { task_id: 'ba1o09pof', tool_use_id: 'toolu_7', status: 'completed', output_file: file, summary: 'Background command "claude -p" completed (exit code 0)' }),
      look
    ])
    expect(states).toEqual([['running'], ['completed']])
    expect(talk('cli-toolu_7').map((i) => i[0])).toEqual(['peer', 'tool'])
    expect(mgr.items('cli-toolu_7').at(-1)).toMatchObject({ kind: 'tool', tool: 'SendMessage', input: { to: 'A', message: 'claude-STUB-ANSWER' } })
  })

  it('중단하면 도는 CLI 서브는 중지다', async () => {
    const { mgr, subs, run } = setup()
    const states: string[][] = []
    await run([
      assistant([bash('toolu_1', 'agy -p "x"')]),
      () => mgr.stop('a'),
      { type: 'result', subtype: 'error_during_execution', is_error: true },
      () => void states.push(subs().map((s) => s.status))
    ])
    expect(states).toEqual([['stopped']])
  })

  // Claude Code가 서브 안에서 실제로 보낸 모양: tool_result에 tool_use_result가 없고, 백그라운드 작업 id는 task_started로 온다
  const inSub = (m: object) => ({ ...m, parent_tool_use_id: 'toolu_agent' })
  const subResult = (id: string, content: string, isError = false) => inSub({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, is_error: isError }] } })
  const agent = assistant([{ type: 'tool_use', id: 'toolu_agent', name: 'Agent', input: { description: 'sub', prompt: 'TASK-SUB call codex', subagent_type: 'general-purpose', run_in_background: false } }])
  const agentStarted = sys('task_started', { task_id: 'a8f7', tool_use_id: 'toolu_agent', description: 'sub', subagent_type: 'general-purpose', is_backgrounded: false, task_type: 'local_agent' })

  it('서브가 부른 CLI: 포그라운드 응답이 붙고, 백그라운드는 끝날 때까지 작업 중이다', async () => {
    const { mgr, subs, talk, run } = setup()
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cli-sub-')), 'task.output')
    fs.writeFileSync(file, 'codex-STUB-ANSWER\n\n[exited with code 0]\n')
    const states: [string, string][][] = []
    const look = () => void states.push(subs().filter((s) => s.provider).map((s) => [s.description, s.status]))
    await run([
      agent,
      agentStarted,
      inSub(assistant([bash('toolu_bg', 'codex exec "SLOW sub background"', { run_in_background: true })])),
      sys('task_started', { task_id: 'b4as39wi0', owned_by_subagent: true, tool_use_id: 'toolu_bg', description: 'codex exec', is_backgrounded: true, parent_task_id: 'a8f7', task_type: 'local_bash' }),
      subResult('toolu_bg', 'Command running in background with ID: b4as39wi0. Output is being written to: C:\\tmp\\b4as39wi0.output.'),
      inSub(assistant([bash('toolu_fg', 'agy -p "FAIL foreground"')])),
      subResult('toolu_fg', 'Exit code 3\nagy-STUB-ERROR', true),
      inSub(assistant([bash('toolu_ok', 'codex exec "quick foreground"')])),
      subResult('toolu_ok', 'codex-STUB-ANSWER'),
      look,
      sys('task_updated', { task_id: 'b4as39wi0', patch: { status: 'completed' } }),
      sys('task_notification', { task_id: 'b4as39wi0', owned_by_subagent: true, tool_use_id: 'toolu_bg', status: 'completed', output_file: file, summary: 'Background command "codex exec" completed (exit code 0)' }),
      look
    ])
    expect(states[0]).toEqual([['SLOW sub background', 'running'], ['FAIL foreground', 'failed'], ['quick foreground', 'completed']])
    expect(states[1]![0]).toEqual(['SLOW sub background', 'completed'])
    // 서브가 부른 CLI의 받는 쪽은 그 서브의 이름이다
    for (const id of ['cli-toolu_ok', 'cli-toolu_fg', 'cli-toolu_bg']) expect(talk(id).slice(1)).toEqual([['tool', 'general-purpose', undefined]])
    expect(mgr.items('cli-toolu_ok').at(-1)!.input).toEqual({ target: 'general-purpose', message: 'codex-STUB-ANSWER' })
  })

  // codex exec --json의 실제 출력 모양
  const events = (text: string) =>
    [{ type: 'thread.started' }, { type: 'item.completed', item: { id: 'i0', type: 'command_execution', command: 'echo x', status: 'completed' } }, { type: 'item.completed', item: { id: 'i1', type: 'agent_message', text } }].map((e) => JSON.stringify(e)).join('\n')

  it('메인이 부른 CLI: 도구 → 답변, 메인 대화에 CLI의 peer 보고(지시를 몰라도)', async () => {
    const { mgr, talk, run } = setup()
    const out = `exit 0\n${events('REPORT')}`
    await run([assistant([bash('toolu_1', 'codex exec --json "$PROMPT"')]), result('toolu_1', out, { stdout: out, stderr: '' }), done])
    expect(talk('cli-toolu_1').slice(1)).toEqual([['tool', 'echo x', undefined], ['tool', 'A', undefined]])
    expect(mgr.items('a').filter((i) => i.kind === 'peer').map((i) => [i.text, i.from, i.fromProvider])).toEqual([['REPORT', 'Codex', 'codex']])
  })

  it('서브가 부른 CLI: 보고는 그 서브 대화에 호출된 AI의 peer로, 메인에는 없다', async () => {
    const { mgr, talk, run } = setup()
    await run([agent, agentStarted, inSub(assistant([bash('toolu_c', 'codex exec --json "workflow/agents/reviewer.md"')])), subResult('toolu_c', events('REPORT'))])
    expect(talk('a8f7').at(-1)).toEqual(['peer', 'REPORT', 'reviewer'])
    expect(mgr.items('a8f7').at(-1)!.fromProvider).toBe('codex')
    expect(mgr.items('a').filter((i) => i.kind === 'peer')).toEqual([])
  })

  it('백그라운드 이벤트 출력도 같고, 20000바이트를 넘는 앞부분의 도구도 읽는다', async () => {
    const { mgr, talk, run } = setup()
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cli-bg-')), 'task.output')
    fs.writeFileSync(file, events('R'.repeat(30000)))
    await run([
      assistant([bash('toolu_7', 'codex exec --json "x"', { run_in_background: true })]),
      result('toolu_7', 'Command running in background with ID: b1.', { stdout: '', stderr: '', backgroundTaskId: 'b1' }),
      done,
      sys('task_notification', { task_id: 'b1', tool_use_id: 'toolu_7', status: 'completed', output_file: file, summary: 'Background command "codex" completed (exit code 0)' })
    ])
    expect(talk('cli-toolu_7').map((i) => i[0])).toEqual(['peer', 'tool', 'tool'])
    expect((mgr.items('cli-toolu_7').at(-1)!.input as { message: string }).message).toHaveLength(30000) // 전송 카드의 본문은 자르지 않는다
    expect(mgr.items('a').filter((i) => i.kind === 'peer')).toHaveLength(1)
  })

  it('JSON 출력을 파일로만 보낸 호출의 셸 출력은 서브에만 보이고 보고하지 않는다', async () => {
    const { mgr, talk, run } = setup()
    await run([assistant([bash('toolu_1', 'agy -p "x" --output-format stream-json >out.jsonl; echo "exit $?"')]), result('toolu_1', 'exit 0', { stdout: 'exit 0', stderr: '' }), done])
    expect(talk('cli-toolu_1').at(-1)).toEqual(['assistant', 'exit 0', undefined])
    expect(mgr.items('a').filter((i) => i.kind === 'peer')).toEqual([])
  })

  it('이벤트 출력에서 뽑은 것이 없으면 원문을 서브에만 보이고 보고하지 않는다', async () => {
    const { mgr, talk, run } = setup()
    const out = '{"type":"thread.started"}'
    await run([assistant([bash('toolu_1', 'codex exec --json "x"')]), result('toolu_1', out, { stdout: out, stderr: '' }), done])
    expect(talk('cli-toolu_1').at(-1)).toEqual(['assistant', out, undefined])
    expect(mgr.items('a').filter((i) => i.kind === 'peer')).toEqual([])
  })

  // 아래 결과 문구·출력은 Claude Code 2.1.355와 agy 1.6.7의 실제 출력
  const startFail = '{"event":"result","result":{"conversation_id":"","status":"ERROR","response":"","error":"unknown agent \\"reviewer\\" (no custom agents are available)","num_turns":0}}'

  it('실행되지 않은 호출(거절·중복 호출)은 서브·보고 없이 Bash 도구 줄만 남는다. 중단 안내는 남긴다', async () => {
    const { mgr, subs, run } = setup()
    const states: number[] = []
    const denied = [
      '<tool_use_error>This call has not run, because a message for you came first. Read it below, and make the call again if it still fits.</tool_use_error>',
      '사용자가 거부했거나 승인 요청이 취소되었습니다.',
      'Permission to use Bash with command agy -p x has been denied.',
      'Permission for this action was denied by the Claude Code auto mode classifier. Reason: x'
    ]
    await run([
      ...denied.map((_, i) => assistant([bash(`toolu_${i}`, 'agy -p "x"')])),
      () => void states.push(subs().length),
      ...denied.map((text, i) => result(`toolu_${i}`, text, `Error: ${text}`, true)),
      assistant([bash('toolu_i', 'agy -p "x"')]),
      result('toolu_i', '[Tool call interrupted: the session ended before this call\'s result was recorded, so its outcome is unknown.]', 'Error', true),
      done
    ])
    expect(states).toEqual([4])
    expect(subs().map((s) => s.id)).toEqual(['cli-toolu_i'])
    expect(mgr.items('cli-toolu_0')).toEqual([])
    expect(mgr.items('a').filter((i) => i.kind === 'peer')).toEqual([])
    expect(mgr.items('a').filter((i) => i.tool === 'Bash')).toHaveLength(5)
  })

  it('서브가 부른 CLI의 시작 실패·미실행도 서브와 부모 peer를 남기지 않는다(백그라운드 포함)', async () => {
    const { mgr, subs, talk, run } = setup()
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cli-fail-')), 'task.output')
    fs.writeFileSync(file, startFail)
    const states: number[] = []
    const look = () => void states.push(subs().filter((s) => s.provider).length)
    await run([
      agent,
      agentStarted,
      inSub(assistant([bash('toolu_n', 'agy -p "x"')])),
      subResult('toolu_n', '<tool_use_error>This call has not run</tool_use_error>', true),
      inSub(assistant([bash('toolu_f', 'agy -p "x" --output-format stream-json 2>&1')])),
      subResult('toolu_f', `exit 1\n${startFail}`),
      inSub(assistant([bash('toolu_bg', 'agy -p "x" --output-format stream-json', { run_in_background: true })])),
      sys('task_started', { task_id: 'b1', tool_use_id: 'toolu_bg', is_backgrounded: true, parent_task_id: 'a8f7', task_type: 'local_bash' }),
      look,
      sys('task_notification', { task_id: 'b1', tool_use_id: 'toolu_bg', status: 'failed', output_file: file, summary: 'Background command "agy" failed' }),
      look
    ])
    expect(states).toEqual([1, 0])
    expect(talk('a8f7').map((i) => i[0])).toEqual(['peer', 'tool', 'tool', 'tool'])
    expect(mgr.items('a').filter((i) => i.kind === 'peer')).toEqual([])
  })

  it('한 명령의 여러 호출: 실패한 호출은 빠지고 지시·답변은 실행된 호출의 것이다. 둘 다 되면 각각 짝이 맞는다', async () => {
    const { mgr, subs, talk, run } = setup()
    const codex = (text: string) => [{ type: 'thread.started' }, { type: 'item.completed', item: { id: 'i', type: 'agent_message', text } }].map((e) => JSON.stringify(e)).join('\n')
    const two = 'agy -p "FIRST" --agent reviewer --output-format json | cut -c1-600; echo ----; agy -p "SECOND" --output-format stream-json >r2.jsonl; cat r2.jsonl'
    const ran = '{"event":"result","result":{"conversation_id":"11111111-1111-1111-1111-111111111111","status":"SUCCESS","response":"SECOND-ANSWER","num_turns":1}}'
    await run([
      assistant([bash('toolu_1', two)]),
      result('toolu_1', `${startFail}\n----\n${ran}`, { stdout: 'x', stderr: '' }),
      assistant([bash('toolu_2', 'codex exec --json "ONE"; codex exec --json "TWO"')]),
      result('toolu_2', `${codex('ONE-ANSWER')}\n${codex('TWO-ANSWER')}`, { stdout: 'x', stderr: '' }),
      done
    ])
    expect(subs().map((s) => s.id)).toEqual(['cli-toolu_1-2', 'cli-toolu_2', 'cli-toolu_2-2'])
    expect(talk('cli-toolu_1-2').map((i) => i[1])).toEqual(['SECOND', 'A'])
    expect(talk('cli-toolu_2').map((i) => i[1])).toEqual(['ONE', 'A'])
    expect(talk('cli-toolu_2-2').map((i) => i[1])).toEqual(['TWO', 'A'])
    expect(mgr.items('cli-toolu_1-2').at(-1)!.input).toMatchObject({ Message: 'SECOND-ANSWER' })
  })
})

describe('호출 하나가 여러 번 실행됨', () => {
  it('반복문은 실행 수만큼 서브를 만들고 각자의 답변과 보고를 가진다', async () => {
    const f = fakeSession()
    const run = (id: string, text: string) => [{ type: 'thread.started', thread_id: id }, { type: 'item.completed', item: { id: 'i', type: 'agent_message', text } }].map((e) => JSON.stringify(e)).join('\n')
    const out = `${run('t1', 'ONE')}\n${run('t2', 'TWO')}`
    await f.run([
      { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'for p in a b; do codex exec --json "$p"; done' } }] }, parent_tool_use_id: null },
      { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: out }] }, parent_tool_use_id: null, tool_use_result: { stdout: out, stderr: '' } },
      { type: 'result', subtype: 'success', is_error: false, result: 'done' }
    ])
    const subs = f.mgr.metas('p')[0]!.subagents
    expect(subs.map((s) => [s.id, s.status])).toEqual([['cli-toolu_1', 'completed'], ['cli-toolu_1-2', 'completed']])
    expect(subs.map((s) => (f.mgr.items(s.id).at(-1)!.input as { message: string }).message)).toEqual(['ONE', 'TWO'])
    expect(f.mgr.items('a').filter((i) => i.kind === 'peer').map((i) => i.text)).toEqual(['ONE', 'TWO'])
  })
})

describe('전송 도구의 긴 본문', () => {
  it('메인 대화(저장 대상)는 6000자에서 자르고 서브 대화는 전문을 둔다', async () => {
    const f = fakeSession()
    const long = 'x'.repeat(7000)
    const send = (id: string, parent: string | null) => ({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: 'SendMessage', input: { to: 'b', message: long } }] }, parent_tool_use_id: parent })
    await f.run([
      send('toolu_main', null),
      { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'toolu_agent', name: 'Agent', input: { prompt: 'W' } }] }, parent_tool_use_id: null },
      { type: 'system', subtype: 'task_started', task_id: 'w1', tool_use_id: 'toolu_agent', subagent_type: 'worker', task_type: 'local_agent', description: 'w' },
      send('toolu_sub', 'toolu_agent'),
      { type: 'result', subtype: 'success', is_error: false, result: 'done' }
    ])
    const size = (id: string) => (f.mgr.items(id).find((i) => i.tool === 'SendMessage')!.input as { message: string }).message.length
    expect([size('a'), size('w1')]).toEqual([6001, 7000])
  })
})
