import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { AgentEvent } from '../../core/sdkMessages'
import { CodexRollouts, UNREAD } from './rollout'

// 줄 모양은 codex 0.172 rollout에서 그대로(쓰지 않는 필드는 뺌). 본문은 가짜 서버의 글, 암호문은 실제 모양(gAAAA…)의 가짜
const MAIN = '01a2b112-3d17-7030-83f0-d66c6855fee3'
const ALPHA = '01a2b112-4382-70c1-ad14-f101f0145867'
const BETA = '01a2b112-45c8-78e3-bb46-5619a8cf634a'
const CIPHER = 'gAAAAABrK8n0c2FtcGxlLWNpcGhlcnRleHQ_-fake0000000000000000=='
const at = '2026-12-26T06:38:16.964Z'

const line = (type: string, payload: object, timestamp = at): string => JSON.stringify({ timestamp, type, payload }) + '\n'
const meta = (id: string, agentPath: string | null): string => line('session_meta', { id, agent_path: agentPath })
const am = (author: string, recipient: string, kind: string, body: { plain?: string; encrypted?: string }, timestamp = at): string =>
  line('response_item', { type: 'agent_message', author, recipient, content: [{ type: 'input_text', text: `Message Type: ${kind}\nTask name: ${recipient}\nSender: ${author}\nPayload:\n${body.plain ?? ''}` }, ...(body.encrypted ? [{ type: 'encrypted_content', encrypted_content: body.encrypted }] : [])] }, timestamp)
const call = (name: string, args: object, callId: string, namespace = 'collaboration'): string => line('response_item', { type: 'function_call', name, namespace, arguments: JSON.stringify(args), call_id: callId })
const output = (callId: string): string => line('response_item', { type: 'function_call_output', call_id: callId, output: '' })

const dirs: string[] = []
afterEach(() => dirs.splice(0).forEach((d) => fs.rmSync(d, { recursive: true, force: true })))

function setup(since = 0, paths: Record<string, string> = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-roll-'))
  dirs.push(root)
  const day = path.join(root, 'sessions', '2026', '12', '26')
  fs.mkdirSync(day, { recursive: true })
  const file = (id: string): string => path.join(day, `rollout-2026-12-26T15-38-14-${id}.jsonl`)
  const events: AgentEvent[] = []
  const rollouts = new CodexRollouts(since, (ev) => events.push(ev), (p) => paths[p])
  return { file, events, rollouts, write: (id: string, text: string) => fs.appendFileSync(file(id), text) }
}

describe('CodexRollouts', () => {
  it('서브→메인 메시지와 알림에 없는 도구를 한 번씩 낸다. 암호문은 안내로 바꾼다', () => {
    const { file, events, rollouts, write } = setup()
    write(MAIN, meta(MAIN, null))
    rollouts.setMain(MAIN, file(MAIN))
    write(MAIN, call('spawn_agent', { task_name: 'alpha', message: CIPHER, fork_turns: 'none' }, 'call_1') + output('call_1'))
    write(MAIN, am('/root/alpha/beta', '/root', 'MESSAGE', { encrypted: CIPHER }))
    write(MAIN, am('/root/alpha', '/root', 'FINAL_ANSWER', { plain: 'ALPHA-FINAL-ANSWER' }))
    write(MAIN, call('wait_agent', { timeout_ms: 10000 }, 'call_5') + output('call_5'))
    rollouts.drain()
    rollouts.drain()
    expect(events).toEqual([
      { kind: 'tool', name: 'spawn_agent', summary: 'alpha', input: { task_name: 'alpha', message: '(암호화되어 볼 수 없습니다. 이전에 시작한 대화라면 /clear 후 보입니다)', fork_turns: 'none' }, id: 'call_1', passive: true },
      { kind: 'toolResult', id: 'call_1' },
      { kind: 'peer', from: 'beta', text: '메시지를 보냈습니다. (암호화되어 볼 수 없습니다. 이전에 시작한 대화라면 /clear 후 보입니다)', unique: true },
      { kind: 'peer', from: 'alpha', text: 'ALPHA-FINAL-ANSWER', unique: true }
    ])
    expect(JSON.stringify(events)).not.toContain('gAAAA')
  })

  it('서브는 자기에게 온 첫 작업 지시부터 낸다(물려받은 상위 기록은 뺀다)', () => {
    const { file, events, rollouts, write } = setup()
    write(MAIN, meta(MAIN, null))
    rollouts.setMain(MAIN, file(MAIN))
    // fork_turns=all인 서브: 자기 meta 뒤에 상위의 meta와 기록이 복사되어 있다
    write(BETA, meta(BETA, '/root/alpha/beta') + meta(ALPHA, '/root/alpha'))
    write(BETA, am('/root', '/root/alpha', 'NEW_TASK', { plain: 'TASK-ALPHA' }) + call('spawn_agent', { task_name: 'beta' }, 'call_13'))
    write(BETA, am('/root/alpha', '/root/alpha/beta', 'NEW_TASK', { encrypted: 'TASK-BETA do the beta work' }))
    write(BETA, call('send_message', { target: '/root', message: 'MSG-BETA-TO-MAIN report' }, 'call_20'))
    rollouts.track(BETA)
    rollouts.drain()
    expect(events).toEqual([
      { kind: 'peer', from: 'alpha', text: 'TASK-BETA do the beta work', unique: true, sub: BETA },
      { kind: 'tool', name: 'send_message', summary: '/root', input: { target: '/root', message: 'MSG-BETA-TO-MAIN report' }, id: 'call_20', passive: true, sub: BETA }
    ])
  })

  // exec 안에서 부른 모양(.scratch/codex-plain/out/nested, resumed): 본문은 받는 쪽 input_text에 평문, 보낸 쪽에는 custom_tool_call(exec)만 있다
  const plain = (id: string, author: string, recipient: string, kind: string, text: string, timestamp = at): string =>
    line('response_item', { type: 'agent_message', id, author, recipient, content: [{ type: 'input_text', text: `Message Type: ${kind}\nTask name: ${recipient}\nSender: ${author}\nPayload:\n${text}` }] }, timestamp)
  const exec = (callId: string, input: string): string => line('response_item', { type: 'custom_tool_call', call_id: callId, name: 'exec', input })
  const execOutput = (callId: string): string => line('response_item', { type: 'custom_tool_call_output', call_id: callId, output: '' })
  const T = Date.parse(at)
  /** app-server의 subAgentActivity 알림(.scratch/codex-plain/out/nested의 모양) */
  const notice = (rollouts: CodexRollouts, id: string, from: string, to: string, agentPath: string, kind = 'interacted', startedAtMs = T) =>
    rollouts.notice('item/completed', { threadId: from, item: { type: 'subAgentActivity', id, kind, agentThreadId: to, agentPath, startedAtMs } })
  const fields = (name: string, to: string, message: string, id: string, sub?: string) => ({ name, summary: to, input: { ...(name === 'spawn_agent' ? { task_name: to } : { target: to }), message }, id, ...(sub ? { sub } : {}) })
  const cards = (events: AgentEvent[]) => events.filter((e) => e.kind === 'tool' || e.kind === 'toolUpdate')
  const start = () => {
    const s = setup(0, { '/root/alpha': ALPHA }) // 앱에서는 알림으로 배운 경로
    s.write(MAIN, meta(MAIN, null))
    s.rollouts.setMain(MAIN, s.file(MAIN))
    s.write(ALPHA, meta(ALPHA, '/root/alpha'))
    s.rollouts.track(ALPHA)
    return s
  }

  it('보낸 때에 카드를 만들고, 받는 쪽이 읽으면 같은 카드의 이름·본문을 채운다', () => {
    const { events, rollouts, write } = start()
    notice(rollouts, 'exec-1', MAIN, ALPHA, '/root/alpha', 'started')
    write(ALPHA, plain('amsg_1', '/root', '/root/alpha', 'NEW_TASK', 'TASK'))
    rollouts.drain()
    notice(rollouts, 'exec-2', MAIN, ALPHA, '/root/alpha')
    notice(rollouts, 'exec-3', MAIN, ALPHA, '/root/alpha')
    expect(cards(events).slice(2)).toEqual([
      { kind: 'tool', passive: true, ...fields('agent_message', 'alpha', UNREAD, 'exec-2') },
      { kind: 'tool', passive: true, ...fields('agent_message', 'alpha', UNREAD, 'exec-3') }
    ])
    events.length = 0
    write(ALPHA, plain('amsg_2', '/root', '/root/alpha', 'MESSAGE', 'QUEUED') + plain('amsg_3', '/root', '/root/alpha', 'NEW_TASK', 'FOLLOW'))
    rollouts.drain()
    expect(cards(events)).toEqual([
      { kind: 'toolUpdate', ...fields('send_message', 'alpha', 'QUEUED', 'exec-2') },
      { kind: 'toolUpdate', ...fields('followup_task', 'alpha', 'FOLLOW', 'exec-3') }
    ])
  })

  it('알림보다 본문이 먼저 읽히면 채워진 카드를 한 번에 낸다. 서브가 메인에게 보낸 것은 그 서브의 카드다', () => {
    const { events, rollouts, write } = start()
    write(MAIN, plain('amsg_1', '/root/alpha', '/root', 'MESSAGE', 'BERRY') + plain('amsg_2', '/root/alpha', '/root', 'FINAL_ANSWER', 'CHERRY'))
    rollouts.drain()
    // FINAL_ANSWER는 전송 호출이 없어 보낸 서브의 카드를 바로 만든다(MESSAGE의 카드는 알림이 만든다)
    const final = { kind: 'tool', passive: true, ...fields('send_message', '/root', 'CHERRY', 'amsg_2#send', ALPHA) }
    expect(cards(events)).toEqual([final])
    notice(rollouts, 'exec-1', ALPHA, MAIN, '/root')
    expect(cards(events)).toEqual([final, { kind: 'tool', passive: true, ...fields('send_message', '/root', 'BERRY', 'exec-1', ALPHA) }])
  })

  it('보낸 시각보다 먼저 기록된 본문은 채우지 않는다. 직접 호출(call_)의 알림에는 카드가 없다', () => {
    const { events, rollouts, write } = start()
    write(MAIN, plain('amsg_old', '/root/alpha', '/root', 'MESSAGE', 'OLD'))
    rollouts.drain()
    notice(rollouts, 'call_1', ALPHA, MAIN, '/root', 'interacted', T + 5000)
    notice(rollouts, 'exec-1', ALPHA, MAIN, '/root', 'interacted', T + 5000)
    expect(cards(events)).toEqual([{ kind: 'tool', passive: true, ...fields('agent_message', '/root', UNREAD, 'exec-1', ALPHA) }])
  })

  it('암호문과 평문이 섞인 thread를 이어 열면 새 줄만, 암호문은 function_call 카드 하나로만 낸다', () => {
    const { file, events, rollouts, write } = setup(Date.parse('2026-12-26T06:40:00Z'))
    const later = '2026-12-26T06:41:00.000Z'
    write(MAIN, meta(MAIN, null))
    rollouts.setMain(MAIN, file(MAIN))
    write(ALPHA, meta(ALPHA, '/root/alpha') + am('/root', '/root/alpha', 'NEW_TASK', { encrypted: CIPHER }))
    write(ALPHA, plain('amsg_new', '/root', '/root/alpha', 'NEW_TASK', 'FIG-62', later))
    // 옛 도구 정의를 가진 서브는 직접 호출: function_call + 암호문
    write(ALPHA, line('response_item', { type: 'function_call', name: 'send_message', namespace: 'collaboration', arguments: JSON.stringify({ target: '/root', message: CIPHER }), call_id: 'call_9' }, later))
    write(MAIN, am('/root/alpha', '/root', 'MESSAGE', { encrypted: CIPHER }, later))
    rollouts.track(ALPHA)
    rollouts.drain()
    notice(rollouts, 'exec-1', MAIN, ALPHA, '/root/alpha', 'interacted', Date.parse('2026-12-26T06:40:59Z'))
    expect(cards(events).map((e) => `${(e as { name: string }).name}:${(e as { id: string }).id}`)).toEqual(['send_message:call_9', 'followup_task:exec-1'])
    expect(JSON.stringify(events)).not.toContain('gAAAA')
  })

  it('exec 안의 list_agents는 카드로 내고, 언급만 한 코드는 내지 않는다', () => {
    const { file, events, rollouts, write } = setup()
    write(MAIN, meta(MAIN, null))
    rollouts.setMain(MAIN, file(MAIN))
    write(MAIN, exec('call_a', 'text(ALL_TOOLS.filter(x => /collaboration__list_agents/.test(x.name)))\n') + execOutput('call_a'))
    for (const [n, code] of [
      'text("how to call: tools.collaboration__list_agents({}) - only mentioned")\n',
      '// await tools.collaboration__list_agents({})\ntext("x")\n',
      'text(`use tools.collaboration__list_agents()`)\n',
      'const re = /"/; text("tools.collaboration__list_agents(")\n'
    ].entries()) write(MAIN, exec(`call_m${n}`, code) + execOutput(`call_m${n}`))
    write(MAIN, exec('call_b', 'const r = await tools.collaboration__list_agents({}); text(r);\n') + execOutput('call_b'))
    rollouts.drain()
    expect(events).toEqual([
      { kind: 'tool', name: 'list_agents', summary: '', input: {}, id: 'call_b', passive: true },
      { kind: 'toolResult', id: 'call_b' }
    ])
  })

  it('이어 연 세션의 지난 줄은 내지 않고, 아직 쓰는 중인 줄은 다음에 읽는다', () => {
    const { file, events, rollouts, write } = setup(Date.parse('2026-12-26T06:40:00Z'))
    write(MAIN, meta(MAIN, null) + am('/root/alpha', '/root', 'FINAL_ANSWER', { plain: 'PAST' }))
    rollouts.setMain(MAIN, file(MAIN))
    const next = am('/root/alpha', '/root', 'MESSAGE', { plain: 'NEW' }, '2026-12-26T06:41:00.000Z')
    write(MAIN, next.slice(0, 40))
    rollouts.drain()
    expect(events).toEqual([])
    write(MAIN, next.slice(40))
    rollouts.drain()
    expect(events.map((e) => e.kind === 'peer' && e.text)).toEqual(['NEW'])
  })
})
