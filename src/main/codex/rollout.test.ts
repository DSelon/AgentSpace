import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { AgentEvent } from '../../core/sdkMessages'
import { CodexRollouts } from './rollout'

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

function setup(since = 0) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-roll-'))
  dirs.push(root)
  const day = path.join(root, 'sessions', '2026', '12', '26')
  fs.mkdirSync(day, { recursive: true })
  const file = (id: string): string => path.join(day, `rollout-2026-12-26T15-38-14-${id}.jsonl`)
  const events: AgentEvent[] = []
  const rollouts = new CodexRollouts(since, (ev) => events.push(ev))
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
      { kind: 'tool', name: 'spawn_agent', summary: 'alpha', input: { task_name: 'alpha', message: '(Codex가 암호화해 표시할 수 없음)', fork_turns: 'none' }, id: 'call_1', passive: true },
      { kind: 'toolResult', id: 'call_1' },
      { kind: 'peer', from: 'beta', text: '메시지를 보냈습니다. 내용은 Codex가 암호화해 표시할 수 없습니다.', unique: true },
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
