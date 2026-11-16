import { describe, expect, it } from 'vitest'
import { normalizeSdkMessage, summarizeToolInput } from './sdkMessages'

describe('normalizeSdkMessage', () => {
  it('init에서 session_id 추출', () => {
    expect(normalizeSdkMessage({ type: 'system', subtype: 'init', session_id: 's1' })).toEqual([{ kind: 'init', sessionId: 's1' }])
  })
  it('init에서 model 추출', () => {
    expect(normalizeSdkMessage({ type: 'system', subtype: 'init', session_id: 's1', model: 'claude-opus-4-1' })).toEqual([
      { kind: 'init', sessionId: 's1', model: 'claude-opus-4-1' }
    ])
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
  it('다른 system 서브타입은 무시', () => {
    expect(normalizeSdkMessage({ type: 'system', subtype: 'hook_started', session_id: 's1' })).toEqual([])
  })
  it('text_delta 스트림 이벤트만 delta로, 서브에이전트 것은 무시', () => {
    const base = { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: '안' } } }
    expect(normalizeSdkMessage({ ...base, parent_tool_use_id: null })).toEqual([{ kind: 'delta', text: '안' }])
    expect(normalizeSdkMessage({ ...base, parent_tool_use_id: 'x' })).toEqual([])
    expect(normalizeSdkMessage({ type: 'stream_event', parent_tool_use_id: null, event: { type: 'message_start' } })).toEqual([])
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
      { kind: 'tool', name: 'Write', summary: 'a.ts' }
    ])
  })
  it('assistant error 필드는 assistantError로', () => {
    const events = normalizeSdkMessage({ type: 'assistant', parent_tool_use_id: null, error: 'rate_limit', message: { content: [] } })
    expect(events).toEqual([{ kind: 'assistantError', error: 'rate_limit' }])
  })
  it('서브에이전트 assistant의 텍스트는 숨기고 도구만 표시', () => {
    const events = normalizeSdkMessage({
      type: 'assistant',
      parent_tool_use_id: 'p',
      message: { content: [{ type: 'text', text: 'hidden' }, { type: 'tool_use', name: 'Read', input: { file_path: 'b' } }] }
    })
    expect(events).toEqual([{ kind: 'tool', name: 'Read', summary: 'b' }])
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
