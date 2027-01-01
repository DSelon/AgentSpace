import { describe, expect, it, vi } from 'vitest'
import type { ChatItem } from '../shared/types'
import { FileService } from './fileService'
import { fakeSession } from './testing/fakeSession'

// 출력 처리(pump) 특성 테스트: 리팩토링 전 현재 동작을 그대로 고정한다. 메시지는 실제 SDK 형식(SDKMessage)을 따른다.
const SID = 's1'
const MAIN = 'claude-opus-5-5'
const SUB = 'claude-sonnet-5-5'
const init = { type: 'system', subtype: 'init', session_id: SID, model: MAIN }
/** assistant 메시지(스트리밍에서는 블록 하나씩 온다). parent: 서브에이전트 안이면 그것을 띄운 Agent 호출 id */
const assistant = (block: object, parent: string | null = null) => ({ type: 'assistant', parent_tool_use_id: parent, session_id: SID, message: { role: 'assistant', model: parent ? SUB : MAIN, content: [block] } })
const say = (text: string, parent: string | null = null) => assistant({ type: 'text', text }, parent)
const use = (id: string, name: string, input: object, parent: string | null = null) => assistant({ type: 'tool_use', id, name, input }, parent)
const callAgent = (id: string, type: string, prompt: string, parent: string | null = null) => use(id, 'Agent', { description: type, prompt, subagent_type: type }, parent)
const toolResult = (id: string, content: unknown, parent: string | null = null) => ({ type: 'user', parent_tool_use_id: parent, session_id: SID, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content }] } })
/** 다른 에이전트가 SendMessage로 보낸 메시지(replay-user-messages) */
const peer = (name: string, body: string, parent: string | null = null) => ({ type: 'user', parent_tool_use_id: parent, session_id: SID, origin: { kind: 'peer', from: name, name, body }, message: { role: 'user', content: `<teammate-message teammate_id="${name}">${body}</teammate-message>` } })
const delta = (text: string, parent: string | null = null) => ({ type: 'stream_event', parent_tool_use_id: parent, session_id: SID, event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } } })
/** 응답 출력 토큰(message_start=새 응답 시작, message_delta=누적) */
const tokens = (n: number, start: boolean, parent: string | null = null) => ({ type: 'stream_event', parent_tool_use_id: parent, session_id: SID, event: start ? { type: 'message_start', message: { usage: { output_tokens: n } } } : { type: 'message_delta', usage: { output_tokens: n } } })
const sys = (subtype: string, o: object) => ({ type: 'system', subtype, session_id: SID, ...o })
const started = (task: string, tool: string, type: string, parent?: string, background = false) =>
  sys('task_started', { task_id: task, tool_use_id: tool, description: type, subagent_type: type, task_type: 'local_agent', is_backgrounded: background, ...(parent ? { parent_task_id: parent } : {}) })
const updated = (task: string, status: string) => sys('task_updated', { task_id: task, patch: { status } })
const notified = (task: string, tool: string, status: string, report?: string) =>
  sys('task_notification', { task_id: task, tool_use_id: tool, status, output_file: '', summary: '', ...(report ? { handback: 'send', handback_report: { text: report } } : {}) })
const bg = (...ids: string[]) => sys('background_tasks_changed', { tasks: ids.map((id) => ({ task_id: id, task_type: 'local_agent', subagent_type: id, description: id })) })
const ok = { type: 'result', subtype: 'success', is_error: false, result: '완료', session_id: SID }
const fail = (...errors: string[]) => ({ type: 'result', subtype: 'error_during_execution', is_error: true, errors, session_id: SID })
/** 서브에이전트 보고(Handback) 원문: 머리말·들여쓰기·agentId·usage 포함 */
const handback = (body: string) => `[Subagent hand-back] The text below is the final report. The report follows:\n  ${body}\nagentId: x1 (use SendMessage with to: 'x1')\n<usage>subagent_tokens: 1\ntool_uses: 0</usage>`
/** 백그라운드로 띄운 Agent 호출: 도구 결과가 곧바로 돌아오고 서브는 계속 돈다 */
const launchBg = (tool: string, task: string, type: string, prompt: string) => [callAgent(tool, type, prompt), started(task, tool, type, undefined, true), toolResult(tool, 'Async agent launched successfully.'), bg(task)]
const EXIT = 'system: 에이전트 프로세스가 종료되었습니다. 다음 메시지를 보내면 다시 시작합니다.'

/** 대화 한 줄을 '종류(보낸 쪽): 본문'으로. 도구 줄은 'tool(도구 이름)' */
const line = (i: ChatItem) => (i.kind === 'tool' ? `tool(${i.tool})` : `${i.kind}${i.from ? `(${i.from})` : ''}: ${i.text}`)
const lines = (items: ChatItem[]) => items.map(line)
type Fake = ReturnType<typeof fakeSession>
const meta = (t: Fake) => t.mgr.metas('p')[0]
const subs = (t: Fake) => meta(t).subagents.map((s) => `${s.id}:${s.status}`)

describe('pump: 턴 시작·종료 상태', () => {
  it('init은 세션 id·모델을 기록하고, result가 오면 running → idle, 파일 작업 표시를 정리한다', async () => {
    const t = fakeSession()
    const seen: [string, number][] = []
    const look = () => void seen.push([meta(t).status, vi.mocked(t.files.clearAgent).mock.calls.length])
    await t.run([init, look, delta('안'), say('안녕하세요'), look, ok, look])
    expect(seen).toEqual([['running', 0], ['running', 0], ['idle', 1]])
    expect(t.agent).toMatchObject({ sessionId: SID, model: MAIN })
    expect(t.notify.push).toHaveBeenCalledWith({ type: 'delta', agentId: 'a', text: '안' })
    expect(lines(t.mgr.items('a'))).toEqual(['assistant: 안녕하세요', EXIT])
  })

  it('오류 result는 실행 실패 안내(본문이 없으면 알 수 없는 오류)를 남기고 idle', async () => {
    const t = fakeSession()
    const seen: string[] = []
    const look = () => void seen.push(meta(t).status)
    await t.run([fail('boom'), look, fail(), look])
    expect(seen).toEqual(['idle', 'idle'])
    expect(lines(t.mgr.items('a'))).toEqual(['system: 실행 실패: boom', 'system: 실행 실패: 알 수 없는 오류', EXIT])
  })

  it('중단 요청 뒤 오는 result는 실행 실패 대신 중단 안내를 남기고 idle', async () => {
    const t = fakeSession()
    const seen: string[] = []
    await t.run([say('작업 중'), () => t.mgr.stop('a'), fail('interrupted'), () => void seen.push(meta(t).status)])
    expect(seen).toEqual(['idle'])
    expect(lines(t.mgr.items('a'))).toEqual(['assistant: 작업 중', 'system: 작업을 중단했습니다.', EXIT])
  })

  it('작업 중에 보낸 메시지는 대기했다가 result 뒤 다음 턴으로 보낸다(running 유지)', async () => {
    const t = fakeSession()
    const seen: [string, number][] = []
    const look = () => void seen.push([meta(t).status, t.input.push.mock.calls.length])
    await t.run([() => t.mgr.send('a', '둘째 요청'), look, ok, look, ok, look])
    expect(seen).toEqual([['running', 0], ['running', 1], ['idle', 1]])
    expect(t.input.push).toHaveBeenCalledWith({ type: 'user', message: { role: 'user', content: '둘째 요청' }, parent_tool_use_id: null })
    expect(lines(t.mgr.items('a'))).toEqual(['user: 둘째 요청', EXIT])
  })

  it('스트림 오류(예외)는 오류 안내를 남기고 error로 바꾼 뒤 종료 안내 없이 idle로 끝난다', async () => {
    const t = fakeSession()
    const history = vi.spyOn(t.store.runtime, 'set')
    await t.run([say('시작'), () => { throw new Error('연결 끊김') }])
    expect(history.mock.calls.map(([, v]) => v.status)).toEqual(['running', 'error', 'idle'])
    expect(lines(t.mgr.items('a'))).toEqual(['assistant: 시작', 'system: 오류: 연결 끊김'])
    expect(t.alive()).toBe(false)
  })
})

describe('pump: 승인·질문 대기(awaiting) 표시', () => {
  it('대기 도구가 생기면 awaiting, 대기 중인 도구의 tool_result(거부 포함)가 모두 오면 해제', async () => {
    const t = fakeSession()
    const seen: boolean[] = []
    const look = () => void seen.push(!!meta(t).awaiting)
    await t.run([
      use('b1', 'Bash', { command: 'rm a' }),
      use('b2', 'Bash', { command: 'rm b' }),
      () => { t.awaiting.add('b1'); t.awaiting.add('b2') }, // PermissionRequest 훅
      look,
      toolResult('b1', 'requires approval'),
      look,
      toolResult('b2', 'ok'),
      look
    ])
    expect(seen).toEqual([true, true, false])
  })

  it('result(상태 변경)가 대기 표시를 지운다', async () => {
    const t = fakeSession()
    const seen: boolean[] = []
    const look = () => void seen.push(!!meta(t).awaiting)
    await t.run([() => t.awaiting.add('b1'), look, ok, look])
    expect(seen).toEqual([true, false])
  })

  it('idle일 때 생긴 대기는 표시하지 않는다', async () => {
    const t = fakeSession()
    const seen: boolean[] = []
    await t.run([ok, () => t.awaiting.add('b1'), () => void seen.push(!!meta(t).awaiting)])
    expect(seen).toEqual([false])
  })
})

describe('pump: 서브에이전트 대화 연결', () => {
  it('Agent 호출 → task_started 뒤 parent_tool_use_id 메시지는 그 서브 대화로, 메인 대화에는 Agent 도구 줄만 남는다', async () => {
    const t = fakeSession()
    const seen: unknown[] = []
    await t.run([
      say('계획을 맡길게요'),
      callAgent('tu1', 'planner', '계획을 세워 줘'),
      started('t1', 'tu1', 'planner'),
      delta('계', 'tu1'),
      say('계획 중', 'tu1'),
      use('r1', 'Read', { file_path: 'a.ts' }, 'tu1'),
      toolResult('r1', 'x', 'tu1'),
      () => void seen.push(structuredClone(meta(t).subagents))
    ])
    expect(seen).toEqual([[{ id: 't1', description: 'planner', type: 'planner', status: 'running', model: SUB }]])
    expect(lines(t.mgr.items('t1'))).toEqual(['peer(A): 계획을 세워 줘', 'assistant: 계획 중', 'tool(Read)'])
    expect(lines(t.pushed('t1'))).toEqual(lines(t.mgr.items('t1')))
    expect(lines(t.mgr.items('a'))).toEqual(['assistant: 계획을 맡길게요', 'tool(Agent)', EXIT])
    expect(t.notify.push).toHaveBeenCalledWith({ type: 'delta', agentId: 't1', text: '계' })
  })

  it('연결되지 않은 parent_tool_use_id의 메시지(모르는 호출, task_started보다 먼저 온 것)는 버린다', async () => {
    const t = fakeSession()
    const seen: number[] = []
    await t.run([
      say('모르는 호출', 'tu9'),
      delta('x', 'tu9'),
      () => void seen.push(t.notify.push.mock.calls.length),
      callAgent('tu1', 'planner', '계획을 세워 줘'),
      say('이른 응답', 'tu1'),
      started('t1', 'tu1', 'planner'),
      say('계획 중', 'tu1')
    ])
    expect(seen).toEqual([0])
    expect(lines(t.mgr.items('t1'))).toEqual(['peer(A): 계획을 세워 줘', 'assistant: 계획 중'])
    expect(lines(t.mgr.items('a'))).toEqual(['tool(Agent)', EXIT])
  })

  it('서브에이전트 상태: task_updated(killed→stopped)·task_notification의 종료 상태를 반영하고, 같은 id의 task_started는 다시 만들지 않는다', async () => {
    const t = fakeSession()
    const seen: string[][] = []
    const look = () => void seen.push(subs(t))
    await t.run([
      callAgent('tu1', 'planner', '가'), started('t1', 'tu1', 'planner'),
      callAgent('tu2', 'worker', '나'), started('t2', 'tu2', 'worker'),
      callAgent('tu3', 'verifier', '다'), started('t3', 'tu3', 'verifier'),
      started('t1', 'tu1', 'planner'),
      look,
      updated('t1', 'completed'), notified('t1', 'tu1', 'completed'),
      notified('t2', 'tu2', 'failed'),
      updated('t3', 'killed'),
      look
    ])
    expect(seen).toEqual([['t1:running', 't2:running', 't3:running'], ['t1:completed', 't2:failed', 't3:stopped']])
  })
})

describe('pump: 지시 말풍선 순서', () => {
  it('서브 대화는 지시가 먼저, 그다음 서브의 응답: task_started가 Agent 호출보다 먼저 와도 같다', async () => {
    const t = fakeSession()
    await t.run([started('t1', 'tu1', 'planner'), callAgent('tu1', 'planner', '계획을 세워 줘'), say('계획 중', 'tu1')])
    expect(lines(t.mgr.items('t1'))).toEqual(['peer(A): 계획을 세워 줘', 'assistant: 계획 중'])
  })

  it('서브 안의 Agent 호출 지시는 하위 서브 대화 맨 앞에 들어가고 보낸 쪽은 상위 서브(type)다', async () => {
    const t = fakeSession()
    await t.run([
      callAgent('tuP', 'planner', '계획해'), started('P', 'tuP', 'planner'),
      say('워커에게 맡김', 'tuP'), callAgent('tuW', 'worker', '구현해', 'tuP'), started('W', 'tuW', 'worker', 'P'),
      say('구현 중', 'tuW')
    ])
    expect(lines(t.mgr.items('W'))).toEqual(['peer(planner): 구현해', 'assistant: 구현 중'])
    expect(lines(t.mgr.items('P'))).toEqual(['peer(A): 계획해', 'assistant: 워커에게 맡김', 'tool(Agent)'])
    expect(meta(t).subagents.map((s) => [s.id, s.parentId])).toEqual([['P', undefined], ['W', 'P']])
  })

  it('지시(prompt)가 비어 있으면 지시 말풍선을 만들지 않는다', async () => {
    const t = fakeSession()
    await t.run([callAgent('tu1', 'planner', '  '), started('t1', 'tu1', 'planner'), say('계획 중', 'tu1')])
    expect(lines(t.mgr.items('t1'))).toEqual(['assistant: 계획 중'])
  })
})

describe('pump: 중첩 보고(52d6bda·1977055·4371faa·dcb93fb)', () => {
  const nest = [callAgent('tuP', 'planner', '계획해'), started('P', 'tuP', 'planner'), callAgent('tuW', 'worker', '구현해', 'tuP'), started('W', 'tuW', 'worker', 'P')]
  const peers = (t: Fake, id: string) => lines(t.mgr.items(id)).filter((l) => l.startsWith('peer'))

  it('서브 안에서 받은 SendMessage(origin.peer)는 그 서브 대화에 peer로 들어간다(보낸 쪽 origin.name)', async () => {
    const t = fakeSession()
    await t.run([...nest, peer('worker', '진행 상황 공유', 'tuP')])
    expect(lines(t.mgr.items('P'))).toEqual(['peer(A): 계획해', 'tool(Agent)', 'peer(worker): 진행 상황 공유'])
  })

  it('서브 안의 하위 서브 Handback tool_result는 상위 서브 대화에 본문만 peer로, 보낸 쪽은 그 호출의 서브(type), 모르는 호출이면 서브에이전트', async () => {
    const t = fakeSession()
    await t.run([...nest, toolResult('tuW', [{ type: 'text', text: handback('구현 끝') }], 'tuP'), toolResult('tuX', handback('출처 모름'), 'tuP'), toolResult('tuY', '일반 결과', 'tuP')])
    expect(peers(t, 'P')).toEqual(['peer(A): 계획해', 'peer(worker): 구현 끝', 'peer(서브에이전트): 출처 모름'])
    expect(peers(t, 'a')).toEqual([])
  })

  it('task_notification의 handback_report는 상위 서브 대화에 peer로(task_updated가 먼저 와도), 최상위 서브의 보고는 만들지 않는다', async () => {
    const t = fakeSession()
    const seen: string[][] = []
    await t.run([...nest, updated('W', 'completed'), notified('W', 'tuW', 'completed', '구현 끝'), updated('P', 'completed'), notified('P', 'tuP', 'completed', '계획 끝'), () => void seen.push(subs(t))])
    expect(peers(t, 'P')).toEqual(['peer(A): 계획해', 'peer(worker): 구현 끝'])
    expect(peers(t, 'a')).toEqual([])
    expect(seen).toEqual([['P:completed', 'W:completed']])
  })

  it('같은 보고가 tool_result로 온 뒤 task_notification으로 또 오면 한 번만 넣는다', async () => {
    const t = fakeSession()
    await t.run([...nest, toolResult('tuW', handback('구현 끝'), 'tuP'), notified('W', 'tuW', 'completed', '구현 끝')])
    expect(peers(t, 'P')).toEqual(['peer(A): 계획해', 'peer(worker): 구현 끝'])
  })

  it('메인 대화의 peer 보고는 머리말·agentId·usage 줄 없이 본문만 보인다(origin.body·봉투 모두)', async () => {
    const t = fakeSession()
    const envelope = { type: 'user', parent_tool_use_id: null, session_id: SID, origin: { kind: 'peer', from: 'w1', name: 'worker' }, message: { role: 'user', content: `<teammate-message teammate_id="w1">${handback('구현 보고')}</teammate-message>` } }
    await t.run([peer('planner', handback('계획 보고')), envelope])
    expect(peers(t, 'a')).toEqual(['peer(planner): 계획 보고', 'peer(worker): 구현 보고'])
  })
})

describe('pump: 서브 대화 회귀(중복·제공자 아이콘)', () => {
  const nest = [callAgent('tuP', 'planner', '계획해'), started('P', 'tuP', 'planner'), callAgent('tuW', 'worker', '구현해', 'tuP'), started('W', 'tuW', 'worker', 'P')]
  const peers = (t: Fake, id: string) => lines(t.mgr.items(id)).filter((l) => l.startsWith('peer'))
  /** 받는 쪽이 SendMessage로 받은 메시지의 사본(origin.peer, 서브 안) */
  const echo = (from: string, body: string, parent: string) => peer(from, body, parent)

  it('SendMessage 호출로 만든 말풍선과 수신 서브가 받는 origin.peer 사본이 겹쳐도 한 번만 보인다(서브 안 발신·메인 발신 모두)', async () => {
    const t = fakeSession()
    await t.run([
      ...nest,
      use('sm1', 'SendMessage', { to: 'P', message: '진행 상황 공유' }, 'tuW'), echo('worker', '진행 상황 공유', 'tuP'),
      use('sm2', 'SendMessage', { to: 'W', message: '서두르세요' }), echo('team-lead', '서두르세요', 'tuW'),
      echo('team-lead', '서두르세요', 'tuW') // 두 번째 사본은 호출 없이 온 별개 메시지라 그대로 보인다
    ])
    expect(peers(t, 'P')).toEqual(['peer(A): 계획해', 'peer(worker): 진행 상황 공유'])
    expect(peers(t, 'W')).toEqual(['peer(planner): 구현해', 'peer(A): 서두르세요', 'peer(team-lead): 서두르세요'])
  })

  it('같은 보고가 task_notification 뒤 tool_result로 와도 한 번만 보인다', async () => {
    const t = fakeSession()
    await t.run([...nest, notified('W', 'tuW', 'completed', '구현 끝'), toolResult('tuW', handback('구현 끝'), 'tuP')])
    expect(peers(t, 'P')).toEqual(['peer(A): 계획해', 'peer(worker): 구현 끝'])
  })

  it('Agent 지시·서브 보고·SendMessage 말풍선과 메인 대화의 peer는 보낸 쪽 제공자(fromProvider)를 갖고, 도구·일반 말풍선은 갖지 않는다', async () => {
    const t = fakeSession()
    await t.run([...nest, say('구현 중', 'tuW'), toolResult('tuW', handback('구현 끝'), 'tuP'), peer('worker', '메인에 보고')])
    const flags = (id: string) => t.mgr.items(id).map((i) => (i.kind === 'peer' ? i.fromProvider ?? '-' : '.'))
    expect(flags('W')).toEqual(['claude', '.'])
    expect(flags('P')).toEqual(['claude', '.', 'claude'])
    expect(flags('a')).toEqual(['.', 'claude', '.'])
  })
})

describe('pump: 프로세스 종료(스트림 끝)', () => {
  it('턴 도중 스트림이 끝나면 종료 안내·idle, running 서브는 stopped(대화는 남김), 대기 표시·백그라운드 목록을 비우고 세션을 지운다', async () => {
    const t = fakeSession()
    const seen: unknown[] = []
    const look = () => void seen.push([meta(t).status, !!meta(t).awaiting, t.mgr.runningAgents('p').map((a) => a.agentName), subs(t), t.alive()])
    await t.run([...launchBg('tu1', 't1', 'planner', '계획해'), say('계획 중', 'tu1'), use('b1', 'Bash', { command: 'ls' }), () => t.awaiting.add('b1'), look])
    look()
    expect(seen).toEqual([
      ['running', true, ['A'], ['t1:running'], true],
      ['idle', false, [], ['t1:stopped'], false]
    ])
    expect(lines(t.mgr.items('t1'))).toEqual(['peer(A): 계획해', 'assistant: 계획 중'])
    expect(lines(t.mgr.items('a')).at(-1)).toBe(EXIT)
    expect(t.files.clearAgent).toHaveBeenCalledWith('a')
  })

  it('result 뒤(idle) 스트림이 끝나도 종료 안내를 남기고 세션을 지운다', async () => {
    const t = fakeSession()
    const seen: unknown[] = []
    await t.run([ok, () => void seen.push([meta(t).status, t.alive()])])
    expect(seen).toEqual([['idle', true]])
    expect(lines(t.mgr.items('a'))).toEqual([EXIT])
    expect([meta(t).status, t.alive()]).toEqual(['idle', false])
  })

  it('우리가 닫으면(closeSession) 남은 메시지는 처리하지 않고 종료 안내도 없다. 상태는 그대로 두고 대기 표시와 running 서브만 정리한다', async () => {
    const t = fakeSession()
    await t.run([callAgent('tu1', 'planner', '가'), started('t1', 'tu1', 'planner'), () => t.awaiting.add('b1'), () => t.closeSession('a'), say('늦은 응답'), say('늦은 서브 응답', 'tu1')])
    expect(lines(t.mgr.items('a'))).toEqual(['tool(Agent)'])
    expect(lines(t.mgr.items('t1'))).toEqual(['peer(A): 가'])
    expect([meta(t).status, !!meta(t).awaiting, subs(t), t.alive()]).toEqual(['running', false, ['t1:stopped'], false])
    expect(t.input.end).toHaveBeenCalled()
  })
})

describe('pump: 백그라운드 서브·CLI 후속 턴의 작업 중 표시(R1)', () => {
  it('메인 턴이 끝나도 살아 있는 백그라운드 서브는 작업 중이고 그 서브의 Write 작업 표시도 남는다. 서브가 끝나고 목록이 비면 정리한다', async () => {
    let service: FileService | undefined
    const t = fakeSession({ files: (running, st, subs) => (service = new FileService(st, { onSnapshotChange: () => {}, onFilesChange: () => {}, runningAgents: running, ...subs })) })
    const seen: unknown[] = []
    const look = () => void seen.push([meta(t).status, subs(t), service!.marks('p')['src/x.ts']?.workers, t.mgr.runningAgents('p').map((a) => a.agentName)])
    const write = { file_path: 'src/x.ts', content: 'x' }
    await t.run([
      ...launchBg('tu1', 't1', 'worker', '구현해'),
      use('w1', 'Write', write, 'tu1'),
      () => service!.onToolStart('p', { id: 'a', name: 'A' }, 'Write', write, 'w1', 't1'), // PreToolUse 훅: 서브 안의 호출은 agent_id(=서브 id)가 함께 온다
      look,
      ok,
      look,
      say('계속 작업', 'tu1'),
      notified('t1', 'tu1', 'completed'),
      bg(),
      look
    ])
    expect(seen).toEqual([
      ['running', ['t1:running'], [{ agentName: 'A', agentId: 'a', sub: 'worker' }], ['A']],
      ['idle', ['t1:running'], [{ agentName: 'A', agentId: 'a', sub: 'worker' }], ['A']],
      ['idle', ['t1:completed'], [], []]
    ])
    expect(lines(t.mgr.items('t1'))).toEqual(['peer(A): 구현해', 'tool(Write)', 'tool(SendMessage)'])
  })

  it('새 메시지를 보내면 끝난 서브만 지우고, 아직 도는 백그라운드 서브는 목록·대화·연결을 유지해 이후 메시지도 그 서브 대화로 간다', async () => {
    const t = fakeSession()
    const seen: unknown[] = []
    const look = () => void seen.push([meta(t).status, subs(t), lines(t.mgr.items('t1')), t.mgr.runningAgents('p').map((a) => a.agentName)])
    await t.run([
      ...launchBg('tu1', 't1', 'worker', '구현해'),
      callAgent('tu2', 'planner', '계획해'), started('t2', 'tu2', 'planner'), notified('t2', 'tu2', 'completed'),
      say('작업 1', 'tu1'),
      ok,
      look,
      () => t.mgr.send('a', '다른 질문'),
      say('작업 2', 'tu1'),
      notified('t1', 'tu1', 'completed'),
      look
    ])
    expect(seen).toEqual([
      ['idle', ['t1:running', 't2:completed'], ['peer(A): 구현해', 'assistant: 작업 1'], ['A']],
      ['running', ['t1:completed'], ['peer(A): 구현해', 'assistant: 작업 1', 'tool(SendMessage)'], ['A']]
    ])
    expect(lines(t.pushed('t1'))).toEqual(['peer(A): 구현해', 'assistant: 작업 1', 'assistant: 작업 2', 'tool(SendMessage)']) // 답변 줄은 뒤이어 지워진다
    expect(t.mgr.items('t2')).toEqual([])
  })

  it('백그라운드 서브가 끝난 뒤 CLI가 스스로 이어 가는 후속 턴은 메인 출력이 오면 작업 중, result가 오면 휴식 중', async () => {
    const t = fakeSession()
    const seen: unknown[] = []
    const look = () => void seen.push([meta(t).status, t.mgr.runningAgents('p').map((a) => a.agentName)])
    await t.run([
      ...launchBg('tu1', 't1', 'worker', '구현해'),
      ok,
      look,
      updated('t1', 'completed'), notified('t1', 'tu1', 'completed'), bg(),
      look,
      delta('워'), say('워커가 구현을 마쳤습니다'), use('e1', 'Edit', { file_path: 'src/x.ts', old_string: 'a', new_string: 'b' }),
      look,
      ok,
      look
    ])
    expect(seen).toEqual([['idle', ['A']], ['idle', []], ['running', ['A']], ['idle', []]])
    expect(lines(t.mgr.items('a'))).toEqual(['tool(Agent)', 'assistant: 워커가 구현을 마쳤습니다', 'tool(Edit)', EXIT])
  })

  it('CLI 후속 턴 중에 보낸 메시지는 바로 보내지 않고 대기열에 넣었다가 그 턴의 result 뒤에 보낸다', async () => {
    const t = fakeSession()
    const seen: unknown[] = []
    const look = () => void seen.push([meta(t).status, t.input.push.mock.calls.length])
    await t.run([ok, delta('후속'), () => t.mgr.send('a', '질문'), look, ok, look, say('답'), ok, look])
    expect(seen).toEqual([['running', 0], ['running', 1], ['idle', 1]])
  })

  it('메인 출력의 첫 신호(message_start 토큰)만으로도 작업 중이 되고, 서브 출력은 메인 턴을 시작하지 않는다', async () => {
    const t = fakeSession()
    const seen: string[] = []
    const look = () => void seen.push(meta(t).status)
    await t.run([...launchBg('tu1', 't1', 'worker', '구현해'), ok, say('서브 작업', 'tu1'), tokens(5, true, 'tu1'), look, tokens(1, true), look])
    expect(seen).toEqual(['idle', 'running'])
  })

  it('오류·한도 대기 상태는 메인 출력이 와도 작업 중으로 덮지 않는다', async () => {
    for (const status of ['error', 'waiting_limit', 'limited']) {
      const t = fakeSession()
      const seen: string[] = []
      await t.run([ok, () => t.store.runtime.set('a', { status }), delta('x'), say('y'), () => void seen.push(meta(t).status)])
      expect(seen).toEqual([status])
    }
  })

  it('끝난 서브가 같은 task_id로 다시 시작되면(SendMessage로 재개) 작업 중으로 돌아가고, 새 호출 id의 메시지도 그 서브 대화로 간다', async () => {
    const t = fakeSession()
    const seen: string[][] = []
    const look = () => void seen.push(subs(t))
    await t.run([
      callAgent('tu1', 'worker', '구현해'), started('t1', 'tu1', 'worker'), say('구현 1', 'tu1'), updated('t1', 'completed'), notified('t1', 'tu1', 'completed'),
      look,
      use('sm1', 'SendMessage', { to: 't1', message: '추가 작업' }), started('t1', 'sm1', 'worker', undefined, true), bg('t1'),
      say('구현 2', 'sm1'),
      look,
      ok,
      look,
      notified('t1', 'sm1', 'completed'), bg(),
      look
    ])
    expect(seen).toEqual([['t1:completed'], ['t1:running'], ['t1:running'], ['t1:completed']])
    expect(lines(t.mgr.items('t1'))).toEqual(['peer(A): 구현해', 'tool(SendMessage)', 'peer(A): 추가 작업', 'tool(SendMessage)'])
  })

  describe('새 턴이 끝난 서브를 지운 뒤 재개된 서브(대화가 비어 보이던 문제)', () => {
    /** 서브가 끝남 → 사용자가 새 턴을 보내 끝난 서브 목록·연결이 지워짐 → 메인이 SendMessage로 재개 */
    const afterClear = (t: Fake, ...resume: unknown[]) =>
      t.run([
        callAgent('tu1', 'planner', '계획해'), started('t1', 'tu1', 'planner'), say('계획 1', 'tu1'), updated('t1', 'completed'), notified('t1', 'tu1', 'completed'), ok,
        () => t.mgr.send('a', '다음 요청'),
        () => void expect(subs(t)).toEqual([]),
        use('sm1', 'SendMessage', { to: 't1', message: '추가 작업' }),
        ...resume
      ])

    it('재개 task_started의 새 호출 id로 온 메시지는 그 서브 대화에 들어가고 지시 말풍선도 남는다', async () => {
      const t = fakeSession()
      await afterClear(t, started('t1', 'sm1', 'planner', undefined, true), say('계획 2', 'sm1'))
      expect(lines(t.mgr.items('t1'))).toEqual(['peer(A): 추가 작업', 'assistant: 계획 2'])
    })

    it('재개 task_started의 새 호출 id 뒤에도 메시지가 원래 Agent 호출 id로 오면 그 서브 대화에 들어간다', async () => {
      const t = fakeSession()
      await afterClear(t, started('t1', 'sm1', 'planner', undefined, true), say('계획 2', 'tu1'), () => expect(meta(t).subagents[0]).toMatchObject({ id: 't1', status: 'running' }))
      expect(lines(t.mgr.items('t1'))).toEqual(['peer(A): 추가 작업', 'assistant: 계획 2'])
    })

    it('재개 task_started에 tool_use_id가 없어도 원래 호출 id의 메시지가 그 서브 대화로 간다', async () => {
      const t = fakeSession()
      const seen: string[][] = []
      await afterClear(t, sys('task_started', { task_id: 't1', description: 'planner', subagent_type: 'planner', task_type: 'local_agent' }), say('계획 2', 'tu1'), () => void seen.push(subs(t)))
      expect(lines(t.mgr.items('t1'))).toContain('assistant: 계획 2')
      expect(seen).toEqual([['t1:running']])
    })

    it('재개 task_started가 없어도 지워진 서브의 호출 id로 온 메시지는 서브를 되살려 대화에 넣는다', async () => {
      const t = fakeSession()
      const seen: string[][] = []
      await afterClear(t, say('계획 2', 'tu1'), () => void seen.push(subs(t)))
      expect(lines(t.mgr.items('t1'))).toContain('assistant: 계획 2')
      expect(seen).toEqual([['t1:running']])
    })
  })

  it('SendMessage는 도는 서브에는 바로, 서브 안에서 보내면 보낸 서브 이름으로 말풍선이 되고, 서브가 아닌 수신자는 무시한다', async () => {
    const t = fakeSession()
    await t.run([
      ...launchBg('tu1', 't1', 'worker', '구현해'),
      ...launchBg('tu2', 't2', 'tester', '시험해'),
      use('sm1', 'SendMessage', { to: 't1', message: '진행해' }),
      use('sm2', 'SendMessage', { to: 't1', message: '시험 결과' }, 'tu2'),
      use('sm3', 'SendMessage', { to: 'other', message: '무시' }),
      peer('B', '다른 에이전트 메시지')
    ])
    expect(lines(t.mgr.items('t1'))).toEqual(['peer(A): 구현해', 'peer(A): 진행해', 'peer(tester): 시험 결과'])
    expect(lines(t.mgr.items('a')).filter((l) => l.startsWith('peer'))).toEqual(['peer(B): 다른 에이전트 메시지'])
  })

  it('서브 안의 출력 토큰은 그 서브 창으로 보내고 메인 토큰에 섞지 않는다', async () => {
    const t = fakeSession()
    await t.run([callAgent('tu1', 'worker', '구현해'), started('t1', 'tu1', 'worker'), tokens(3, true), tokens(7, true, 'tu1'), tokens(20, false, 'tu1'), tokens(9, false), tokens(4, true, 'tu9')])
    const sent = t.notify.push.mock.calls.map((c) => c[0]).filter((e) => e.type === 'tokens')
    expect(sent).toEqual([
      { type: 'tokens', agentId: 'a', tokens: 3, start: true },
      { type: 'tokens', agentId: 't1', tokens: 7, start: true },
      { type: 'tokens', agentId: 't1', tokens: 20, start: undefined },
      { type: 'tokens', agentId: 'a', tokens: 9, start: undefined }
    ])
  })
})

describe('pump: 재개된 서브를 agent_id로 귀속(실제 SDK 채록 형식, 대화가 비고 모델 칸이 —이던 문제)', () => {
  // SDK 0.3.325 채록: 서브 안 assistant·user 메시지는 parent_tool_use_id=처음 띄운 Agent 호출 id, agent_id=그 서브의 task_id(재개해도 같다).
  // SendMessage로 재개하면 task_started.tool_use_id는 SendMessage 호출 id다. 프로세스를 다시 열고 재개하면 앱은 처음 Agent 호출 id를 본 적이 없다.
  const of = (agentId: string, msg: object) => ({ ...msg, agent_id: agentId, subagent_type: agentId === 'tW' ? 'worker' : 'planner' })

  it('A. 같은 프로세스에서 새 턴 뒤 재개(백그라운드·포그라운드 둘 다): 각 서브 대화·모델·지시 말풍선이 제자리로 가고 메인에는 섞이지 않는다', async () => {
    const t = fakeSession()
    await t.run([
      init,
      callAgent('tuB', 'planner', '계획해'), bg('tB'), started('tB', 'tuB', 'planner', undefined, true), toolResult('tuB', 'Async agent launched successfully.'),
      callAgent('tuF', 'worker', '구현해'), started('tF', 'tuF', 'worker'),
      of('tB', say('계획 1', 'tuB')), of('tF', say('구현 1', 'tuF')),
      updated('tB', 'completed'), notified('tB', 'tuB', 'completed'), bg(),
      updated('tF', 'completed'), notified('tF', 'tuF', 'completed'), toolResult('tuF', '구현 1'),
      say('둘 다 끝'), ok,
      () => t.mgr.send('a', '다음 요청'),
      use('sm1', 'SendMessage', { to: 'tB', message: '추가 계획' }), bg('tB'), started('tB', 'sm1', 'planner', undefined, true), toolResult('sm1', 'sent'),
      use('sm2', 'SendMessage', { to: 'tF', message: '추가 구현' }), bg('tB', 'tF'), started('tF', 'sm2', 'worker', undefined, true), toolResult('sm2', 'sent'),
      of('tB', use('r1', 'Read', { file_path: 'note.txt' }, 'tuB')), of('tB', toolResult('r1', 'x', 'tuB')),
      say('전달했습니다'),
      delta('계', 'tuB'),
      of('tB', say('계획 2', 'tuB')), updated('tB', 'completed'), notified('tB', 'sm1', 'completed'), bg('tF'),
      ok,
      of('tF', say('구현 2', 'tuF')), updated('tF', 'completed'), notified('tF', 'sm2', 'completed'), bg(),
      say('모두 끝'), ok
    ])
    expect(lines(t.mgr.items('tB'))).toEqual(['peer(A): 추가 계획', 'tool(Read)', 'tool(SendMessage)'])
    expect(lines(t.mgr.items('tF'))).toEqual(['peer(A): 추가 구현', 'tool(SendMessage)'])
    expect(meta(t).subagents.map((s) => [s.id, s.status, s.model])).toEqual([['tB', 'completed', SUB], ['tF', 'completed', SUB]])
    expect(lines(t.mgr.items('a'))).toEqual(['tool(Agent)', 'tool(Agent)', 'peer(planner): 계획 1', 'peer(worker): 구현 1', 'assistant: 둘 다 끝', 'user: 다음 요청', 'tool(SendMessage)', 'tool(SendMessage)', 'assistant: 전달했습니다', 'peer(planner): 계획 2', 'peer(worker): 구현 2', 'assistant: 모두 끝', EXIT])
    expect(t.notify.push).toHaveBeenCalledWith({ type: 'delta', agentId: 'tB', text: '계' })
  })

  it('B. 프로세스를 다시 연 뒤 재개: 처음 보는 호출 id로 와도 agent_id로 그 서브의 대화·모델·지시 말풍선·글자 흐름이 채워지고 메인에는 섞이지 않는다', async () => {
    const t = fakeSession()
    const seen: unknown[] = []
    await t.run([
      init,
      use('sm1', 'SendMessage', { to: 'tP', message: '추가 계획' }), bg('tP'), started('tP', 'sm1', 'planner', undefined, true), toolResult('sm1', 'sent'),
      of('tP', use('r1', 'Read', { file_path: 'note.txt' }, 'tuOld')), of('tP', toolResult('r1', 'x', 'tuOld')),
      say('계획자에게 전달했습니다'),
      ok,
      delta('계', 'tuOld'), tokens(4, true, 'tuOld'),
      of('tP', say('계획 2', 'tuOld')),
      () => void seen.push(structuredClone(meta(t).subagents)),
      updated('tP', 'completed'), notified('tP', 'sm1', 'completed'), bg(),
      say('완료'), ok
    ])
    expect(seen).toEqual([[{ id: 'tP', description: 'planner', type: 'planner', status: 'running', model: SUB }]])
    expect(lines(t.mgr.items('tP'))).toEqual(['peer(A): 추가 계획', 'tool(Read)', 'tool(SendMessage)'])
    expect(lines(t.pushed('tP'))).toEqual(['peer(A): 추가 계획', 'tool(Read)', 'assistant: 계획 2', 'tool(SendMessage)'])
    expect(lines(t.mgr.items('a'))).toEqual(['tool(SendMessage)', 'assistant: 계획자에게 전달했습니다', 'peer(planner): 계획 2', 'assistant: 완료', EXIT])
    expect(t.notify.push).toHaveBeenCalledWith({ type: 'delta', agentId: 'tP', text: '계' })
    expect(t.notify.push).toHaveBeenCalledWith({ type: 'tokens', agentId: 'tP', tokens: 4, start: true })
  })

  it('B. 다시 연 뒤 재개된 서브가 띄운 하위 서브: 지시·대화·모델·보고가 각자 대화로 가고, 파일 작업은 하위 서브로 귀속된다', async () => {
    let service: FileService | undefined
    const t = fakeSession({ files: (running, st, subs) => (service = new FileService(st, { onSnapshotChange: () => {}, onFilesChange: () => {}, runningAgents: running, ...subs })) })
    const write = { file_path: 'src/x.ts', content: 'x' }
    const seen: unknown[] = []
    await t.run([
      init,
      use('sm1', 'SendMessage', { to: 'tP', message: '추가 계획' }), bg('tP'), started('tP', 'sm1', 'planner', undefined, true), toolResult('sm1', 'sent'), ok,
      of('tP', say('워커에게 맡김', 'tuOld')), of('tP', callAgent('tuW', 'worker', '구현해', 'tuOld')), started('tW', 'tuW', 'worker', 'tP'),
      of('tW', use('w1', 'Write', write, 'tuW')),
      () => service!.onToolStart('p', { id: 'a', name: 'A' }, 'Write', write, 'w1', 'tW'), // PreToolUse 훅: agent_id(=하위 서브 id)
      () => void seen.push(service!.marks('p')['src/x.ts']?.workers),
      updated('tW', 'completed'), notified('tW', 'tuW', 'completed', '구현 끝'), of('tP', toolResult('tuW', handback('구현 끝'), 'tuOld')),
      of('tP', say('계획 끝', 'tuOld'))
    ])
    expect(lines(t.mgr.items('tP'))).toEqual(['peer(A): 추가 계획', 'assistant: 워커에게 맡김', 'tool(Agent)', 'peer(worker): 구현 끝', 'assistant: 계획 끝'])
    expect(lines(t.mgr.items('tW'))).toEqual(['peer(planner): 구현해', 'tool(Write)'])
    expect(meta(t).subagents.map((s) => [s.id, s.parentId, s.model])).toEqual([['tP', undefined, SUB], ['tW', 'tP', SUB]])
    expect(seen).toEqual([[{ agentName: 'A', agentId: 'a', sub: 'worker' }]])
    expect(lines(t.mgr.items('a'))).toEqual(['tool(SendMessage)', EXIT])
  })

  it('모르는 agent_id(숨김 작업 등)의 메시지는 서브를 만들지 않고 버리며, 대상을 모르는 SendMessage 지시는 그 서브가 나타날 때까지 보관했다가 한 번만 넣는다', async () => {
    const t = fakeSession()
    const seen: string[][] = []
    await t.run([
      of('tX', say('숨김 작업', 'tuX')),
      use('sm1', 'SendMessage', { to: 'tP', message: '추가 계획' }),
      sys('task_started', { task_id: 'tP', description: 'planner', subagent_type: 'planner', task_type: 'local_agent', is_backgrounded: true }), // 재개 task_started에 tool_use_id가 없어도
      of('tP', say('계획 2', 'tuOld')),
      peer('team-lead', '추가 계획', 'tuOld'), // 수신 쪽 사본(origin.peer)은 한 번만
      () => void seen.push(subs(t))
    ])
    expect(seen).toEqual([['tP:running']])
    expect(lines(t.mgr.items('tP'))).toEqual(['peer(A): 추가 계획', 'assistant: 계획 2'])
    expect(t.mgr.items('tX')).toEqual([])
    expect(lines(t.mgr.items('a'))).toEqual(['tool(SendMessage)', EXIT])
  })

  it('오류로 끝난 SendMessage 지시(권한 거부 등)는 나중에 재개돼도 보이지 않고, 성공한 지시는 한 번만 보인다(끝난 서브·처음 보는 서브 모두)', async () => {
    /** 오류 tool_result(is_error) */
    const denied = (id: string) => ({ type: 'user', parent_tool_use_id: null, session_id: SID, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, is_error: true, content: 'Permission denied' }] } })
    const resume = [
      use('sm1', 'SendMessage', { to: 'tP', message: '실패한 지시' }), denied('sm1'),
      use('sm2', 'SendMessage', { to: 'tP', message: '두 번째 지시' }), bg('tP'), started('tP', 'sm2', 'planner', undefined, true), toolResult('sm2', 'sent'),
      of('tP', say('계획 2', 'tuP'))
    ]
    const ended = fakeSession()
    await ended.run([callAgent('tuP', 'planner', '계획해'), started('tP', 'tuP', 'planner'), of('tP', say('계획 1', 'tuP')), updated('tP', 'completed'), notified('tP', 'tuP', 'completed'), ...resume])
    expect(lines(ended.mgr.items('tP'))).toEqual(['peer(A): 계획해', 'tool(SendMessage)', 'peer(A): 두 번째 지시', 'assistant: 계획 2'])
    const reopened = fakeSession()
    await reopened.run(resume)
    expect(lines(reopened.mgr.items('tP'))).toEqual(['peer(A): 두 번째 지시', 'assistant: 계획 2'])
  })
})
