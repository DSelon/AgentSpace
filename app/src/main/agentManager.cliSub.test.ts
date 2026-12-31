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
    expect(talk('cli-toolu_1')).toEqual([['peer', 'Say hello in one word.', 'A'], ['assistant', 'agy-STUB-ANSWER', undefined], ['tool', 'A', undefined]])
    expect(mgr.items('cli-toolu_1').at(-1)).toMatchObject({ tool: 'send_message', input: { Recipient: 'A', Message: 'agy-STUB-ANSWER' } })
    expect(talk('cli-toolu_2').slice(-2)).toEqual([['assistant', 'codex-STUB-ERROR', undefined], ['tool', 'A', undefined]])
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
    expect(talk('cli-toolu_7').at(-2)).toEqual(['assistant', 'claude-STUB-ANSWER', undefined])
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
    const { subs, talk, run } = setup()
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
    expect(talk('cli-toolu_ok').slice(-2)).toEqual([['assistant', 'codex-STUB-ANSWER', undefined], ['tool', 'general-purpose', undefined]])
    expect(talk('cli-toolu_fg').slice(-2)).toEqual([['assistant', 'agy-STUB-ERROR', undefined], ['tool', 'general-purpose', undefined]])
    expect(talk('cli-toolu_bg').slice(1)).toEqual([['assistant', 'codex-STUB-ANSWER', undefined], ['tool', 'general-purpose', undefined]])
  })

  // codex exec --json의 실제 출력 모양
  const events = (text: string) =>
    [{ type: 'thread.started' }, { type: 'item.completed', item: { id: 'i0', type: 'command_execution', command: 'echo x', status: 'completed' } }, { type: 'item.completed', item: { id: 'i1', type: 'agent_message', text } }].map((e) => JSON.stringify(e)).join('\n')

  it('메인이 부른 CLI: 도구 → 답변, 메인 대화에 CLI의 peer 보고(지시를 몰라도)', async () => {
    const { mgr, talk, run } = setup()
    const out = `exit 0\n${events('REPORT')}`
    await run([assistant([bash('toolu_1', 'codex exec --json "$PROMPT"')]), result('toolu_1', out, { stdout: out, stderr: '' }), done])
    expect(talk('cli-toolu_1').slice(1)).toEqual([['tool', 'echo x', undefined], ['assistant', 'REPORT', undefined], ['tool', 'A', undefined]])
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
    expect(talk('cli-toolu_7').map((i) => i[0])).toEqual(['peer', 'tool', 'assistant', 'tool'])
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
})
