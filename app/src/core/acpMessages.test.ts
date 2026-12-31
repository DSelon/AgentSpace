import { describe, expect, it } from 'vitest'
import { acpCommands, acpToolOf, AcpNormalizer, agyToolOf } from './acpMessages'

describe('acpToolOf', () => {
  it('execute는 Bash, 명령은 rawInput.command 우선·없으면 제목', () => {
    expect(acpToolOf({ kind: 'execute', title: 'Run ls', rawInput: { command: 'ls -la' } })).toMatchObject({ name: 'Bash', summary: 'ls -la', input: { command: 'ls -la', description: 'Run ls' } })
    expect(acpToolOf({ kind: 'execute', title: 'npm test' })).toMatchObject({ name: 'Bash', summary: 'npm test', input: { command: 'npm test' } })
  })
  it('edit의 diff 내용은 Edit(old/new)·새 파일은 Write로 바꿔 diff 표시와 파일 추적을 함께 쓴다', () => {
    expect(acpToolOf({ kind: 'edit', title: 'Edit a.ts', content: [{ type: 'diff', path: '/p/a.ts', oldText: 'a', newText: 'b' }] })).toEqual({ name: 'Edit', summary: '/p/a.ts', input: { file_path: '/p/a.ts', old_string: 'a', new_string: 'b' } })
    expect(acpToolOf({ kind: 'edit', title: 'Create', content: [{ type: 'diff', path: '/p/n.ts', oldText: null, newText: 'x' }] })).toEqual({ name: 'Write', summary: '/p/n.ts', input: { file_path: '/p/n.ts', content: 'x' } })
  })
  it('diff가 없는 edit는 locations의 경로를 쓴다', () => {
    expect(acpToolOf({ kind: 'edit', title: 'Edit', locations: [{ path: '/p/b.ts' }] })).toMatchObject({ name: 'Edit', input: { file_path: '/p/b.ts' } })
  })
  it('read·delete·fetch·search와 알 수 없는 종류', () => {
    expect(acpToolOf({ kind: 'read', title: 'Read', locations: [{ path: '/p/r.md' }] })).toMatchObject({ name: 'Read', input: { file_path: '/p/r.md' } })
    expect(acpToolOf({ kind: 'delete', title: 'rm', locations: [{ path: '/p/d' }] })).toMatchObject({ name: 'Delete', input: { path: '/p/d' } })
    expect(acpToolOf({ kind: 'fetch', title: 'Fetch', rawInput: { url: 'https://x.dev' } })).toMatchObject({ name: 'WebFetch', summary: 'https://x.dev' })
    expect(acpToolOf({ kind: 'search', title: 'grep', rawInput: { pattern: 'foo' } })).toMatchObject({ name: 'Search', summary: 'foo' })
    expect(acpToolOf({ kind: 'other', title: 'custom_tool', rawInput: { a: 1 } })).toMatchObject({ name: 'custom_tool' })
  })
})

describe('acpCommands', () => {
  it('이름의 / 접두사를 떼고 설명 첫 줄과 입력 힌트를 담는다. 이름 없는 항목은 건너뛴다', () => {
    expect(acpCommands([{ name: '/review', description: '코드 검토\n자세히', input: { hint: '<대상>' } }, { name: 'plain' }, { description: '이름 없음' }, null])).toEqual([
      { name: 'review', description: '코드 검토', argumentHint: '<대상>' },
      { name: 'plain', description: '', argumentHint: '' }
    ])
    expect(acpCommands(undefined)).toEqual([])
  })
})

describe('AcpNormalizer', () => {
  const chunk = (text: string) => ({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } })

  it('응답 조각은 delta로 내고, 턴이 끝나면 모아서 text 하나로 확정한다', () => {
    const n = new AcpNormalizer()
    expect(n.handle(chunk('안'))).toEqual([{ kind: 'delta', text: '안' }])
    expect(n.handle(chunk('녕'))).toEqual([{ kind: 'delta', text: '녕' }])
    expect(n.endTurn()).toEqual([{ kind: 'text', text: '안녕' }])
    expect(n.endTurn()).toEqual([])
  })

  it('도구 호출이 오면 그 앞의 텍스트를 먼저 확정한 뒤 tool 이벤트를 낸다', () => {
    const n = new AcpNormalizer()
    n.handle(chunk('먼저 확인합니다.'))
    const out = n.handle({ sessionUpdate: 'tool_call', toolCallId: 't1', title: 'ls', kind: 'execute', status: 'pending', rawInput: { command: 'ls' } })
    expect(out).toEqual([
      { kind: 'text', text: '먼저 확인합니다.' },
      { kind: 'tool', name: 'Bash', summary: 'ls', input: { command: 'ls' }, id: 't1' }
    ])
  })

  it('도구 갱신: completed는 성공, failed는 실패로 끝내고 진행 중 갱신·모르는 id는 무시한다', () => {
    const n = new AcpNormalizer()
    n.handle({ sessionUpdate: 'tool_call', toolCallId: 't1', title: 'x', kind: 'execute', status: 'pending' })
    expect(n.handle({ sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'in_progress' })).toEqual([])
    expect(n.handle({ sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed' })).toEqual([{ kind: 'toolResult', id: 't1', ok: true }])
    expect(n.handle({ sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed' })).toEqual([]) // 이미 끝남
    n.handle({ sessionUpdate: 'tool_call', toolCallId: 't2', title: 'y', kind: 'execute' })
    expect(n.handle({ sessionUpdate: 'tool_call_update', toolCallId: 't2', status: 'failed' })).toEqual([{ kind: 'toolResult', id: 't2', ok: false }])
    expect(n.handle({ sessionUpdate: 'tool_call_update', toolCallId: 'nope', status: 'completed' })).toEqual([])
  })

  it('이미 끝난 상태로 오는 도구 호출은 시작과 끝을 함께 낸다', () => {
    const n = new AcpNormalizer()
    const out = n.handle({ sessionUpdate: 'tool_call', toolCallId: 't1', title: 'Read', kind: 'read', status: 'completed', locations: [{ path: '/p/a' }] })
    expect(out.map((e) => e.kind)).toEqual(['tool', 'toolResult'])
  })

  it('usage_update는 컨텍스트 토큰·윈도우 크기, 추론 조각·재생 중 사용자 메시지·계획은 무시한다', () => {
    const n = new AcpNormalizer()
    expect(n.handle({ sessionUpdate: 'usage_update', used: 1200, size: 100000 })).toEqual([{ kind: 'context', tokens: 1200, max: 100000 }])
    expect(n.handle({ sessionUpdate: 'usage_update', used: 0, size: 10 })).toEqual([])
    for (const s of ['agent_thought_chunk', 'user_message_chunk', 'plan', 'current_mode_update']) expect(n.handle({ sessionUpdate: s, content: { type: 'text', text: 'x' } })).toEqual([])
    expect(n.handle(null)).toEqual([])
  })

  it('공백뿐인 응답은 text로 확정하지 않는다', () => {
    const n = new AcpNormalizer()
    n.handle(chunk('  \n'))
    expect(n.flush()).toEqual([])
  })
})

describe('agy의 MCP 도구 호출 표시(실제 형식)', () => {
  const args = { to: '루나', message: '안녕' }
  it("바로 부르는 앱 도구와 call_mcp_tool 모두 Codex처럼 '서버.도구'와 도구 인자로 보인다", () => {
    const eager = acpToolOf({ name: 'mcp_agentspace_send_to_agent', kind: 'other', title: 'Run mcp_agentspace_send_to_agent', rawInput: { ...args, toolSummary: 's' } })
    const lazy = acpToolOf({ name: 'call_mcp_tool', kind: 'execute', title: 'MCP Tool send_to_agent', rawInput: { ServerName: 'agentspace', ToolName: 'send_to_agent', Arguments: args } })
    for (const t of [eager, lazy]) expect(t).toEqual({ name: 'agentspace.send_to_agent', summary: JSON.stringify(args), input: args })
  })
})

describe('Antigravity 서브에이전트 도구 호출', () => {
  const call = (toolCallId: string) => ({ sessionUpdate: 'tool_call', toolCallId, kind: 'execute', rawInput: { command: 'ls' } })
  it("'<conversationId>:<호출 id>'만 서브의 호출이고, 접두사 없는 상위 호출은 서브가 아니다", () => {
    const n = new AcpNormalizer()
    const main = n.handle(call('c037c68e-4e93-42ba-9a91-5132826bc257'))
    expect(main[0]).not.toHaveProperty('sub')
    expect(n.handle(call('step:3'))[0]).not.toHaveProperty('sub')
    n.handle({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '상위 응답' } })
    const sub = n.handle(call('bf87ba6e-3d0b-4330-81f6-8abdce38fa04:2af88c96'))
    expect(sub).toEqual([expect.objectContaining({ kind: 'tool', sub: 'bf87ba6e-3d0b-4330-81f6-8abdce38fa04' })])
    expect(n.endTurn()).toEqual([{ kind: 'text', text: '상위 응답' }])
  })
})

describe('agy 1.6.4 실제 출력', () => {
  const command = 'claude -p "FAIL this one"'
  const start = { sessionUpdate: 'tool_call', toolCallId: '3b63f9fa', name: 'run_command', kind: 'execute', status: 'in_progress', title: command, rawInput: { CommandLine: command, WaitMsBeforeAsync: 8000, toolSummary: 'test' } }
  const output = 'Command exited with code 1.\n\nCommand output:\nclaude-STUB-ERROR  \r\n'

  it('CLI 호출은 종료 코드가 0이 아니면 completed여도 실패이고 출력을 함께 낸다', () => {
    const n = new AcpNormalizer()
    n.handle(start)
    expect(n.handle({ sessionUpdate: 'tool_call_update', toolCallId: '3b63f9fa', name: 'run_command', status: 'completed', rawOutput: { output, exit_code: 1 } })).toEqual([
      { kind: 'shellOutput', id: '3b63f9fa', text: output },
      { kind: 'toolResult', id: '3b63f9fa', ok: false }
    ])
  })

  it('kind other 도구는 도구 이름과 알아볼 수 있는 요약으로 보인다', () => {
    expect(acpToolOf({ name: 'invoke_subagent', kind: 'other', title: 'Run invoke_subagent', rawInput: { Prompt: 'TASK-ALPHA do alpha', Role: 'Alpha Keeper', TypeName: 'self' } })).toMatchObject({ name: 'invoke_subagent', summary: 'Alpha Keeper' })
    expect(acpToolOf({ name: 'send_message', kind: 'other', title: 'Run send_message', rawInput: { Message: 'MSG-MAIN-TO-ALPHA hello', Recipient: '9e82f428-2bec-400c-9266-9728ced71591' } })).toMatchObject({ name: 'send_message', summary: 'MSG-MAIN-TO-ALPHA hello' })
  })

  it('대화 기록의 tool_calls도 ACP 호출과 같은 모양으로 바꾼다', () => {
    expect(agyToolOf('run_command', { CommandLine: 'echo BETA-SHELL', WaitMsBeforeAsync: 3000 })).toMatchObject({ name: 'Bash', summary: 'echo BETA-SHELL' })
    expect(agyToolOf('read_file', { Path: 'C:\\proj\\a.txt' })).toMatchObject({ name: 'Read', summary: 'C:\\proj\\a.txt' })
    expect(agyToolOf('edit_file', { Path: 'a.txt', Target: 'hello', Replacement: 'bye' })).toEqual({ name: 'Edit', summary: 'a.txt', input: { file_path: 'a.txt', old_string: 'hello', new_string: 'bye' } })
  })
})

describe('agy acp: 거절된 CLI 호출(agy 1.6.7 실제 알림)', () => {
  it('실행되지 않음으로 표시하고 출력을 내지 않는다', () => {
    const n = new AcpNormalizer()
    const call = { toolCallId: 'f56', name: 'run_command', kind: 'execute', title: 'agy -p "hi"', rawInput: { CommandLine: 'agy -p "hi"' } }
    n.handle({ sessionUpdate: 'tool_call', status: 'in_progress', ...call })
    expect(n.handle({ sessionUpdate: 'tool_call_update', status: 'failed', rawOutput: 'permission check failed for command "agy -p hi": user denied permission to run command:', ...call })).toEqual([{ kind: 'toolResult', id: 'f56', ok: false, notRun: true }])
  })
})
