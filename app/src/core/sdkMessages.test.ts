import { describe, expect, it } from 'vitest'
import { normalizeSdkMessage } from './sdkMessages'
import { summarizeToolInput } from './toolDetail'

describe('normalizeSdkMessage', () => {
  it('init에서 session_id 추출', () => {
    expect(normalizeSdkMessage({ type: 'system', subtype: 'init', session_id: 's1' })).toEqual([{ kind: 'init', sessionId: 's1' }])
  })
  it('init에서 model 추출', () => {
    expect(normalizeSdkMessage({ type: 'system', subtype: 'init', session_id: 's1', model: 'claude-opus-4-1' })).toEqual([
      { kind: 'init', sessionId: 's1', model: 'claude-opus-4-1' }
    ])
  })
  it('최상위 assistant의 usage는 입력 토큰 합으로, 서브에이전트 메시지는 제외', () => {
    const message = { content: [], usage: { input_tokens: 10, cache_read_input_tokens: 200, cache_creation_input_tokens: 5, output_tokens: 99 } }
    expect(normalizeSdkMessage({ type: 'assistant', message })).toEqual([{ kind: 'usage', tokens: 215 }])
    expect(normalizeSdkMessage({ type: 'assistant', message, parent_tool_use_id: 'tu1' }).some((e) => e.kind === 'usage')).toBe(false)
    expect(normalizeSdkMessage({ type: 'assistant', message: { content: [], usage: {} } })).toEqual([])
  })
  it('session_title_changed는 title 이벤트로', () => {
    expect(normalizeSdkMessage({ type: 'system', subtype: 'session_title_changed', title: ' 하하 ', session_id: 's1' })).toEqual([{ kind: 'title', title: '하하' }])
    expect(normalizeSdkMessage({ type: 'system', subtype: 'session_title_changed', title: '  ', session_id: 's1' })).toEqual([])
  })
  it('task_started: 서브에이전트만 started로, ambient/skip_transcript/비에이전트 작업은 제외', () => {
    const base = { type: 'system', subtype: 'task_started', task_id: 't1', description: '조사', session_id: 's1' }
    expect(normalizeSdkMessage({ ...base, task_type: 'local_agent', subagent_type: 'Explore' })).toEqual([{ kind: 'subagent', phase: 'started', id: 't1', description: '조사', type: 'Explore' }])
    expect(normalizeSdkMessage({ ...base, subagent_type: 'general-purpose' })).toHaveLength(1)
    expect(normalizeSdkMessage({ ...base, task_type: 'local_agent' })).toEqual([{ kind: 'subagent', phase: 'started', id: 't1', description: '조사', type: undefined }])
    expect(normalizeSdkMessage({ ...base, task_type: 'local_agent', ambient: true })).toEqual([])
    expect(normalizeSdkMessage({ ...base, task_type: 'local_agent', skip_transcript: true })).toEqual([])
    expect(normalizeSdkMessage({ ...base, task_type: 'local_bash' })).toEqual([])
  })
  it('task_notification의 handback_report를 ended 이벤트의 report로 전달', () => {
    const n = { type: 'system', subtype: 'task_notification', task_id: 'w', status: 'completed', handback: 'send', handback_report: { text: ' 보고 ' } }
    expect(normalizeSdkMessage(n)).toEqual([{ kind: 'subagent', phase: 'ended', id: 'w', status: 'completed', report: '보고' }])
  })

  it('task_notification/task_updated: 종료 상태만 ended로, 알 수 없는 상태는 무시', () => {
    const n = { type: 'system', subtype: 'task_notification', task_id: 't1' }
    expect(normalizeSdkMessage({ ...n, status: 'failed' })).toEqual([{ kind: 'subagent', phase: 'ended', id: 't1', status: 'failed' }])
    expect(normalizeSdkMessage({ ...n, status: 'weird' })).toEqual([])
    const u = { type: 'system', subtype: 'task_updated', task_id: 't1' }
    expect(normalizeSdkMessage({ ...u, patch: { status: 'killed' } })).toEqual([{ kind: 'subagent', phase: 'ended', id: 't1', status: 'stopped' }])
    expect(normalizeSdkMessage({ ...u, patch: { status: 'completed' } })).toEqual([{ kind: 'subagent', phase: 'ended', id: 't1', status: 'completed' }])
    expect(normalizeSdkMessage({ ...u, patch: { status: 'running' } })).toEqual([])
    expect(normalizeSdkMessage({ ...u, patch: { description: 'x' } })).toEqual([])
  })
  it('background_tasks_changed는 살아 있는 백그라운드 서브에이전트 id 목록으로(local_agent만, ambient·셸 제외, 빈 목록 포함)', () => {
    const tasks = [
      { task_id: 'p', task_type: 'local_agent', subagent_type: 'planner', description: 'planner' },
      { task_id: 'w', task_type: 'local_agent', description: 'watch', ambient: true },
      { task_id: 'b', task_type: 'local_bash', description: 'npm run dev', parent_task_id: 'p' }
    ]
    const msg = { type: 'system', subtype: 'background_tasks_changed', session_id: 's1' }
    expect(normalizeSdkMessage({ ...msg, tasks })).toEqual([{ kind: 'backgroundAgents', ids: ['p'] }])
    expect(normalizeSdkMessage({ ...msg, tasks: [] })).toEqual([{ kind: 'backgroundAgents', ids: [] }])
    expect(normalizeSdkMessage({ ...msg, tasks: [tasks[1]] })).toEqual([{ kind: 'backgroundAgents', ids: [] }])
    expect(normalizeSdkMessage({ ...msg, tasks: [tasks[2]] })).toEqual([{ kind: 'backgroundAgents', ids: [] }])
    expect(normalizeSdkMessage(msg)).toEqual([])
  })
  it('다른 system 서브타입은 무시', () => {
    expect(normalizeSdkMessage({ type: 'system', subtype: 'hook_started', session_id: 's1' })).toEqual([])
  })
  it('text_delta 스트림 이벤트만 delta로, 서브에이전트 것은 sub 표시', () => {
    const base = { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: '안' } } }
    expect(normalizeSdkMessage({ ...base, parent_tool_use_id: null })).toEqual([{ kind: 'delta', text: '안' }])
    expect(normalizeSdkMessage({ ...base, parent_tool_use_id: 'x' })).toEqual([{ kind: 'delta', text: '안', sub: 'x' }])
    expect(normalizeSdkMessage({ type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_start' } })).toEqual([])
  })
  it('message_start/message_delta의 output_tokens는 outTokens로, 서브에이전트 것은 sub(띄운 도구 호출 id)를 붙인다', () => {
    const start = { type: 'stream_event', parent_tool_use_id: null, event: { type: 'message_start', message: { usage: { output_tokens: 1 } } } }
    expect(normalizeSdkMessage(start)).toEqual([{ kind: 'outTokens', tokens: 1, start: true }])
    const delta = { type: 'stream_event', parent_tool_use_id: null, event: { type: 'message_delta', usage: { output_tokens: 42 } } }
    expect(normalizeSdkMessage(delta)).toEqual([{ kind: 'outTokens', tokens: 42 }])
    expect(normalizeSdkMessage({ ...delta, parent_tool_use_id: 'x' })).toEqual([{ kind: 'outTokens', tokens: 42, sub: 'x' }])
    expect(normalizeSdkMessage({ ...start, parent_tool_use_id: 'x' })).toEqual([{ kind: 'outTokens', tokens: 1, start: true, sub: 'x' }])
  })
  it('assistant: 텍스트와 도구 호출을 순서대로', () => {
    const events = normalizeSdkMessage({
      type: 'assistant',
      parent_tool_use_id: null,
      message: {
        content: [
          { type: 'text', text: '파일을 만들게요' },
          { type: 'tool_use', name: 'Write', input: { file_path: 'a.ts', content: 'x' } }
        ]
      }
    })
    expect(events).toEqual([
      { kind: 'text', text: '파일을 만들게요' },
      { kind: 'tool', name: 'Write', summary: 'a.ts', input: { file_path: 'a.ts', content: 'x' } }
    ])
  })
  it('tool_use의 id를 tool 이벤트에 싣는다', () => {
    const events = normalizeSdkMessage({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'tu1', name: 'Agent', input: { prompt: '조사해 줘' } }] } })
    expect(events).toEqual([{ kind: 'tool', name: 'Agent', summary: expect.any(String), input: { prompt: '조사해 줘' }, id: 'tu1' }])
  })
  it('user 메시지의 tool_result는 toolResult로, is_error면 ok: false를 싣는다', () => {
    const events = normalizeSdkMessage({
      type: 'user',
      parent_tool_use_id: null,
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'b1', is_error: true, content: 'requires approval' }, { type: 'tool_result', tool_use_id: 'b2', content: 'ok' }, { type: 'text', text: 'x' }] }
    })
    expect(events).toEqual([{ kind: 'toolResult', id: 'b1', ok: false }, { kind: 'toolResult', id: 'b2' }])
  })
  it('assistant error 필드는 assistantError로', () => {
    const events = normalizeSdkMessage({ type: 'assistant', parent_tool_use_id: null, error: 'rate_limit', message: { content: [] } })
    expect(events).toEqual([{ kind: 'assistantError', error: 'rate_limit' }])
  })
  it('서브에이전트 assistant의 텍스트·도구·모델은 sub(parent_tool_use_id)를 달아 낸다', () => {
    const events = normalizeSdkMessage({
      type: 'assistant',
      parent_tool_use_id: 'p',
      message: { model: 'claude-sonnet-5-5', content: [{ type: 'text', text: '조사 결과' }, { type: 'tool_use', name: 'Read', input: { file_path: 'b' } }] }
    })
    expect(events).toEqual([
      { kind: 'subModel', sub: 'p', model: 'claude-sonnet-5-5' },
      { kind: 'text', text: '조사 결과', sub: 'p' },
      { kind: 'tool', name: 'Read', summary: 'b', input: expect.anything(), sub: 'p' }
    ])
  })
  it('서브 안 assistant·user 메시지의 agent_id는 다른 이벤트보다 먼저 subLink로(채록 형식), 메인 메시지·stream_event는 내지 않는다', () => {
    const sub = { parent_tool_use_id: 'tuOld', agent_id: 'tP', subagent_type: 'planner', session_id: 's1' }
    expect(normalizeSdkMessage({ type: 'assistant', ...sub, message: { model: 'claude-haiku-5-5', content: [{ type: 'text', text: '계획' }] } })).toEqual([
      { kind: 'subLink', sub: 'tuOld', agentId: 'tP' },
      { kind: 'subModel', sub: 'tuOld', model: 'claude-haiku-5-5' },
      { kind: 'text', text: '계획', sub: 'tuOld' }
    ])
    expect(normalizeSdkMessage({ type: 'user', ...sub, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'r1', content: 'x' }] } })).toEqual([
      { kind: 'subLink', sub: 'tuOld', agentId: 'tP' },
      // 서브의 결과에는 tool_use_result가 없어 글 결과는 셸 출력 후보로도 낸다(CLI를 부른 호출만 쓰인다)
      { kind: 'shellOutput', id: 'r1', text: 'x' },
      { kind: 'toolResult', id: 'r1' }
    ])
    expect(normalizeSdkMessage({ type: 'assistant', parent_tool_use_id: null, session_id: 's1', message: { content: [{ type: 'text', text: '메인' }] } })).toEqual([{ kind: 'text', text: '메인' }])
    expect(normalizeSdkMessage({ type: 'assistant', parent_tool_use_id: 'tuOld', message: { content: [] } })).toEqual([])
    expect(normalizeSdkMessage({ type: 'stream_event', parent_tool_use_id: 'tuOld', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: '계' } } })).toEqual([{ kind: 'delta', text: '계', sub: 'tuOld' }])
  })
  it('서브에이전트 assistant의 error는 부모 오류로 보지 않는다', () => {
    expect(normalizeSdkMessage({ type: 'assistant', parent_tool_use_id: 'p', error: 'rate_limit', message: { content: [] } })).toEqual([])
  })
  it('task_started의 tool_use_id/parent_task_id 보존', () => {
    expect(
      normalizeSdkMessage({ type: 'system', subtype: 'task_started', task_id: 't2', tool_use_id: 'toolu_2', parent_task_id: 't1', spawn_depth: 2, task_type: 'local_agent', description: '하위', subagent_type: 'Explore' })
    ).toEqual([{ kind: 'subagent', phase: 'started', id: 't2', description: '하위', type: 'Explore', toolUseId: 'toolu_2', parentId: 't1' }])
  })
  it('서브에이전트 모양 샘플(3단 중첩) 종단 변환: 시작 -> 메시지 귀속 -> 종료', () => {
    const stream = [
      { type: 'system', subtype: 'task_started', task_id: 'a1', tool_use_id: 'tu1', task_type: 'local_agent', description: '조사', subagent_type: 'Explore', spawn_depth: 1 },
      { type: 'assistant', parent_tool_use_id: 'tu1', message: { model: 'claude-haiku-5-5', content: [{ type: 'tool_use', name: 'Agent', input: { description: '하위', prompt: 'x' } }] } },
      { type: 'system', subtype: 'task_started', task_id: 'a2', tool_use_id: 'tu2', parent_task_id: 'a1', task_type: 'local_agent', description: '하위', spawn_depth: 2 },
      { type: 'assistant', parent_tool_use_id: 'tu2', message: { model: 'claude-haiku-5-5', content: [{ type: 'text', text: '더 아래' }] } },
      { type: 'system', subtype: 'task_started', task_id: 'a3', tool_use_id: 'tu3', parent_task_id: 'a2', task_type: 'local_agent', description: '손자', spawn_depth: 3 },
      { type: 'system', subtype: 'task_notification', task_id: 'a3', status: 'completed' },
      { type: 'assistant', parent_tool_use_id: null, message: { model: 'claude-opus-5-5', content: [{ type: 'text', text: '메인 응답' }] } }
    ]
    const events = stream.flatMap(normalizeSdkMessage)
    expect(events.filter((e) => e.kind === 'subagent' && e.phase === 'started').map((e) => e.kind === 'subagent' && e.phase === 'started' && [e.id, e.parentId])).toEqual([['a1', undefined], ['a2', 'a1'], ['a3', 'a2']])
    expect(events.filter((e) => e.kind === 'text')).toEqual([
      { kind: 'text', text: '더 아래', sub: 'tu2' },
      { kind: 'text', text: '메인 응답' }
    ])
    expect(events.filter((e) => e.kind === 'subModel')).toHaveLength(2)
    expect(events.at(-2)).toEqual({ kind: 'subagent', phase: 'ended', id: 'a3', status: 'completed' })
  })
  it('rate_limit_event 변환, 알 수 없는 status는 무시', () => {
    expect(
      normalizeSdkMessage({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: 123, utilization: 0.9 } })
    ).toEqual([{ kind: 'rateLimit', info: { status: 'rejected', resetsAt: 123, utilization: 0.9 } }])
    expect(normalizeSdkMessage({ type: 'rate_limit_event', rate_limit_info: { status: 'weird' } })).toEqual([])
  })
  it('rate_limit_event의 rateLimitType 보존', () => {
    expect(normalizeSdkMessage({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', rateLimitType: 'seven_day', utilization: 12 } })).toEqual([
      { kind: 'rateLimit', info: { status: 'allowed', utilization: 12, rateLimitType: 'seven_day' } }
    ])
  })
  it('result: 성공/오류 구분', () => {
    expect(normalizeSdkMessage({ type: 'result', subtype: 'success', is_error: false, result: '끝', session_id: 's' })).toEqual([
      { kind: 'result', ok: true, text: '끝', sessionId: 's' }
    ])
    expect(normalizeSdkMessage({ type: 'result', subtype: 'error_during_execution', is_error: true, errors: ['a', 'b'], session_id: 's' })).toEqual([
      { kind: 'result', ok: false, text: 'a\nb', sessionId: 's' }
    ])
  })
  it('다른 에이전트가 SendMessage로 보낸 user 메시지는 peer 이벤트', () => {
    const base = { type: 'user', parent_tool_use_id: null }
    expect(normalizeSdkMessage({ ...base, origin: { kind: 'peer', from: 'a1', name: 'planner', body: ' 안녕 ' }, message: { role: 'user', content: 'x' } })).toEqual([{ kind: 'peer', from: 'planner', text: '안녕' }])
    expect(normalizeSdkMessage({ ...base, origin: { kind: 'peer', from: 'a1' }, message: { role: 'user', content: '<teammate-message teammate_id="a1">hi</teammate-message>' } })).toEqual([{ kind: 'peer', from: 'a1', text: 'hi' }])
    expect(normalizeSdkMessage({ ...base, origin: { kind: 'human' }, message: { role: 'user', content: 'hi' } })).toEqual([])
  })
  it('peer 텍스트가 Handback 머리말이면 본문만 표시(body·봉투 양쪽), 머리말 없으면 그대로', () => {
    const hb = "[Subagent hand-back] The text below is the final report. The report follows:\n  pong\n  둘째\nagentId: a1 (use SendMessage with to: 'a1')\n<usage>subagent_tokens: 1</usage>"
    const base = { type: 'user', origin: { kind: 'peer', from: 'a1', name: 'worker' } }
    expect(normalizeSdkMessage({ ...base, origin: { ...base.origin, body: hb }, message: { role: 'user', content: 'x' } })).toEqual([{ kind: 'peer', from: 'worker', text: 'pong\n둘째' }])
    expect(normalizeSdkMessage({ ...base, message: { role: 'user', content: `<teammate-message teammate_id="a1">${hb}</teammate-message>` } })).toEqual([{ kind: 'peer', from: 'worker', text: 'pong\n둘째' }])
    expect(normalizeSdkMessage({ ...base, origin: { ...base.origin, body: '[Subagent hand-back] 프레임만' }, message: { role: 'user', content: 'x' } })).toEqual([{ kind: 'peer', from: 'worker', text: '[Subagent hand-back] 프레임만' }])
  })

  it('서브 안의 tool_result Handback은 toolResult와 함께 보고 본문만 peer 이벤트로(fromTool 포함)', () => {
    const text = "[Subagent hand-back] The text below is the final report. The report follows:\n  pong\n  둘째 줄\nagentId: a6a2 (use SendMessage with to: 'a6a2')\n<usage>subagent_tokens: 1\ntool_uses: 0</usage>"
    const mk = (content: unknown, parent?: string) => ({ type: 'user', ...(parent ? { parent_tool_use_id: parent } : {}), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_child', content }] } })
    expect(normalizeSdkMessage(mk([{ type: 'text', text }], 'toolu_parent'))).toEqual([
      { kind: 'toolResult', id: 'toolu_child' },
      { kind: 'peer', from: '', text: 'pong\n둘째 줄', sub: 'toolu_parent', fromTool: 'toolu_child' }
    ])
    expect(normalizeSdkMessage(mk(text, 'toolu_parent')).map((e) => e.kind)).toEqual(['toolResult', 'peer'])
    // 최상위(sub 없음)와 일반 결과는 toolResult만
    expect(normalizeSdkMessage(mk([{ type: 'text', text }]))).toEqual([{ kind: 'toolResult', id: 'toolu_child' }])
    expect(normalizeSdkMessage(mk('ok', 'toolu_parent'))).toEqual([{ kind: 'shellOutput', id: 'toolu_child', text: 'ok' }, { kind: 'toolResult', id: 'toolu_child' }])
  })

  it('서브에이전트 안에서 받은 peer 메시지(중첩 SubagentHandback)는 sub를 달아 peer 이벤트', () => {
    expect(normalizeSdkMessage({ type: 'user', parent_tool_use_id: 'toolu_1', origin: { kind: 'peer', from: 'a2', name: 'worker', body: '완료' }, message: { role: 'user', content: 'x' } })).toEqual([{ kind: 'peer', from: 'worker', text: '완료', sub: 'toolu_1' }])
  })
  it('객체가 아닌 입력은 빈 배열', () => {
    expect(normalizeSdkMessage(null)).toEqual([])
    expect(normalizeSdkMessage('x')).toEqual([])
  })
})

describe('summarizeToolInput', () => {
  it('명령/경로 필드를 우선, 길면 자른다', () => {
    expect(summarizeToolInput('Bash', { command: 'ls' })).toBe('ls')
    expect(summarizeToolInput('Bash', { command: 'x'.repeat(300) }).length).toBe(161)
  })
  it('알려진 필드가 없으면 JSON', () => {
    expect(summarizeToolInput('Foo', { a: 1 })).toBe('{"a":1}')
    expect(summarizeToolInput('Foo', null)).toBe('')
  })
})

describe('다른 AI CLI를 부른 Bash 결과(실제 Claude Code 출력)', () => {
  const user = (id: string, content: string, run: unknown, isError = false) => ({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, is_error: isError }] }, parent_tool_use_id: null, tool_use_result: run })

  it('성공·실패·백그라운드의 출력과 작업 id', () => {
    expect(normalizeSdkMessage(user('toolu_1', 'agy-STUB-ANSWER', { stdout: 'agy-STUB-ANSWER', stderr: '' }))).toEqual([{ kind: 'shellOutput', id: 'toolu_1', text: 'agy-STUB-ANSWER' }, { kind: 'toolResult', id: 'toolu_1' }])
    expect(normalizeSdkMessage(user('toolu_2', 'Exit code 3\ncodex-STUB-ERROR', 'Error: Exit code 3\ncodex-STUB-ERROR', true))).toEqual([{ kind: 'shellOutput', id: 'toolu_2', text: 'Exit code 3\ncodex-STUB-ERROR' }, { kind: 'toolResult', id: 'toolu_2', ok: false }])
    const bg = user('toolu_7', 'Command running in background with ID: ba1o09pof.', { stdout: '', stderr: '', backgroundTaskId: 'ba1o09pof' })
    expect(normalizeSdkMessage(bg)[0]).toMatchObject({ kind: 'shellOutput', background: 'ba1o09pof' })
  })

  it('백그라운드 셸 작업의 끝 알림은 출력 파일을 함께 낸다', () => {
    const msg = { type: 'system', subtype: 'task_notification', task_id: 'ba1o09pof', tool_use_id: 'toolu_7', status: 'completed', output_file: 'C:\\tmp\\tasks\\ba1o09pof.output', summary: 'Background command "claude -p \\"SLOW background job\\" --model haiku" completed (exit code 0)' }
    expect(normalizeSdkMessage(msg)).toEqual([
      { kind: 'shellDone', taskId: 'ba1o09pof', status: 'completed', outputFile: 'C:\\tmp\\tasks\\ba1o09pof.output' },
      { kind: 'subagent', phase: 'ended', id: 'ba1o09pof', status: 'completed' }
    ])
  })
})

describe('전송 도구의 본문은 자르지 않는다', () => {
  it('SubagentHandback·SendMessage는 전문, 다른 도구는 6000자에서 자른다', () => {
    const long = 'x'.repeat(7000)
    const input = (name: string) => (normalizeSdkMessage({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't', name, input: { message: long } }] }, parent_tool_use_id: 'p' }).find((e) => e.kind === 'tool') as { input: { message: string } }).input.message
    expect([input('SubagentHandback'), input('SendMessage'), input('Other')].map((s) => s.length)).toEqual([7000, 7000, 6001])
  })
})
