import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { AgentEvent } from '../../core/sdkMessages'
import { AgySubagents } from './subagents'

// 파일 모양은 agy 1.6.4 brain 기록 그대로(쓰지 않는 필드는 뺌)
const dirs: string[] = []
afterEach(() => dirs.splice(0).forEach((d) => fs.rmSync(d, { recursive: true, force: true })))

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-sub-'))
  dirs.push(root)
  const write = (conv: string, file: string, value: string, flag = 'w'): void => {
    const p = path.join(root, conv, '.system_generated', file)
    fs.mkdirSync(path.dirname(p), { recursive: true })
    fs.writeFileSync(p, value, { flag })
  }
  let n = 0
  const events: AgentEvent[] = []
  const subs = new AgySubagents(root, (ev) => events.push(ev))
  subs.begin('root')
  return {
    subs,
    events,
    spawn: (parent: string, child: string, role: string) => write(parent, `subagents/${child}.json`, JSON.stringify({ conversationId: child, subagentDescriptor: { typeName: 'self', role } })),
    message: (to: string, sender: string, content: string, second: number, source?: string) =>
      write(to, `messages/m${++n}.json`, JSON.stringify({ sender, recipient: to, content, timestamp: `2026-12-26T06:41:${second}.500Z`, ...(source ? { sourceMetadata: { conversationId: source } } : {}) })),
    idle: (to: string, child: string, last: string, second: number) =>
      write(to, `messages/m${++n}.json`, JSON.stringify({ sender: 'system', content: `Subagent ${child} has gone idle. This was the subagent's most recent response: ${last}`, timestamp: `2026-12-26T06:41:${second}.500Z`, sourceMetadata: { conversationId: child } })),
    step: (conv: string, o: object) => write(conv, 'logs/transcript_full.jsonl', JSON.stringify(o) + '\n', 'a'),
    peers: () => events.flatMap((e) => (e.kind === 'peer' ? [[e.fromTool ?? 'root', e.sub ?? 'root', e.text]] : []))
  }
}
const planner = (step_index: number, tool_calls: object[]) => ({ step_index, source: 'MODEL', type: 'PLANNER_RESPONSE', created_at: '2026-12-26T06:41:31Z', tool_calls })
const generic = (step_index: number, content: string, extra: object = {}) => ({ step_index, source: 'MODEL', type: 'GENERIC', created_at: '2026-12-26T06:41:32Z', content: `Created At: x\nCompleted At: y\n${content}`, ...extra })

describe('AgySubagents 메시지', () => {
  it('서브→메인, 서브→중첩, 중첩→서브, 건너뛴 단계를 받는 쪽에 한 번씩 낸다. 타이머는 메시지가 아니다', () => {
    const t = setup()
    t.spawn('root', 'a', 'Alpha Keeper')
    t.spawn('a', 'b', 'Beta Keeper')
    t.message('a', 'root', 'TASK-ALPHA do alpha', 10)
    t.message('b', 'a', 'TASK-BETA do beta', 11)
    t.message('root', 'a', 'MSG-ALPHA-TO-MAIN progress', 12)
    t.message('a', 'b', 'MSG-BETA-TO-ALPHA report', 13)
    t.message('root', 'b', 'MSG-BETA-TO-MAIN report', 14)
    t.message('b', 'root', 'MSG-MAIN-TO-BETA skip level', 15)
    t.message('root', 'root/task-16', 'timer', 16)
    t.subs.scan()
    t.subs.scan()
    expect(t.peers()).toEqual([
      ['a', 'root', 'MSG-ALPHA-TO-MAIN progress'],
      ['b', 'root', 'MSG-BETA-TO-MAIN report'],
      ['root', 'a', 'TASK-ALPHA do alpha'],
      ['b', 'a', 'MSG-BETA-TO-ALPHA report'],
      ['a', 'b', 'TASK-BETA do beta'],
      ['root', 'b', 'MSG-MAIN-TO-BETA skip level']
    ])
    expect(t.events.filter((e) => e.kind === 'peer')[0]).toMatchObject({ from: 'Alpha Keeper' })
  })

  it('send_message와 같은 내용의 끝 알림 보고는 한 번만 보인다', () => {
    const t = setup()
    t.spawn('root', 'a', 'Alpha Keeper')
    t.message('root', 'a', '작업 완료', 10)
    t.idle('root', 'a', '작업 완료', 11)
    t.subs.scan()
    expect(t.peers()).toEqual([['a', 'root', '작업 완료']])
    expect(t.events.filter((e) => e.kind === 'tool')).toEqual([]) // 전송 호출의 카드는 기록·ACP에서 이미 온다
  })

  it('전송 호출 없는 끝 알림 보고는 보낸 자식에 send_message 카드를 남긴다', () => {
    const t = setup()
    t.spawn('root', 'a', 'Alpha Keeper')
    t.idle('root', 'a', '작업 완료', 11)
    t.subs.scan()
    t.subs.scan()
    expect(t.events.filter((e) => e.kind === 'tool')).toEqual([expect.objectContaining({ name: 'send_message', summary: '메인', input: { Recipient: 'root', Message: '작업 완료' }, sub: 'a', passive: true })])
  })

  it('중첩 서브의 자동 보고 카드 요약은 받는 상위 서브의 이름이다', () => {
    const t = setup()
    t.spawn('root', 'a', 'Alpha Keeper')
    t.spawn('a', 'b', 'Beta Keeper')
    t.idle('a', 'b', '끝', 11)
    t.subs.scan()
    expect(t.events.filter((e) => e.kind === 'tool')).toEqual([expect.objectContaining({ summary: 'Alpha Keeper', sub: 'b' })])
  })
})

describe('AgySubagents 서브 도구(ACP가 보내지 않는 호출)', () => {
  const read = { name: 'read_file', args: { Path: 'C:\\proj\\a.txt' } }
  const run = { name: 'run_command', args: { CommandLine: 'echo ALPHA-SHELL', WaitMsBeforeAsync: 3000, toolSummary: 'test' } }
  const tools = (events: AgentEvent[]) => events.flatMap((e) => (e.kind === 'tool' ? [`${e.name} ${e.summary}`] : []))

  it('기록의 tool_calls를 도구로 내고 결과로 닫는다', () => {
    const t = setup()
    t.spawn('root', 'a', 'Alpha Keeper')
    t.step('a', planner(1, [read]))
    t.step('a', generic(2, 'Showing lines 1-1 of 1\nbye'))
    t.subs.scan()
    expect(tools(t.events)).toEqual(['Read C:\\proj\\a.txt'])
    expect(t.events.at(-1)).toEqual({ kind: 'toolResult', id: 'a#1.0', ok: true })
  })

  it('ACP로도 온 호출은 어느 쪽이 먼저 와도 한 번만 보인다', () => {
    const t = setup()
    t.spawn('root', 'a', 'Alpha Keeper')
    expect(t.subs.acpTool('a', 'run_command', run.args)).toBe(false) // ACP가 먼저
    t.step('a', planner(1, [run]))
    t.step('a', generic(2, 'Command exited with code 0.', { exit_code: 0 }))
    t.subs.scan()
    expect(tools(t.events)).toEqual([])
    t.step('a', planner(3, [run]))
    t.subs.scan() // 기록이 먼저
    expect(tools(t.events)).toEqual(['Bash echo ALPHA-SHELL'])
    expect(t.subs.acpTool('a', 'run_command', run.args)).toBe(true)
  })
})

describe('AgySubagents 서브의 백그라운드 CLI(agy 1.6.4 실제 기록)', () => {
  const command = { name: 'run_command', args: { CommandLine: 'codex exec "SLOW job"', WaitMsBeforeAsync: 500, toolSummary: 'test' } }
  const running = { step_index: 2, source: 'MODEL', type: 'GENERIC', status: 'RUNNING', created_at: '2026-12-26T06:41:31Z', content: 'Created At: x\nTool is running as a background task with task id: a/task-2\nTask Description: codex exec "SLOW job"' }
  const done = (code: number) => `Task id "a/task-2" finished with result:\nDuration: 14s\nCommand exited with code ${code}.\n\nCommand output:\ncodex-STUB-ANSWER\r\n\nLog: file:///C:/tmp/task-2.log`
  const results = (events: AgentEvent[]) => events.filter((e) => e.kind === 'shellOutput' || e.kind === 'toolResult')

  it.each([[0, true], [1, false]])('작업 결과 메시지가 올 때까지 끝내지 않고, 오면 실제 출력과 종료 코드 %i를 낸다', (code, ok) => {
    const t = setup()
    t.spawn('root', 'a', 'Alpha Keeper')
    t.step('a', planner(1, [command]))
    t.step('a', running)
    t.subs.scan()
    expect(results(t.events)).toEqual([])
    t.message('a', 'a/task-2', done(code), 45)
    t.subs.scan()
    expect(results(t.events)).toEqual([
      { kind: 'shellOutput', id: 'a#1.0', text: `Duration: 14s\nCommand exited with code ${code}.\n\nCommand output:\ncodex-STUB-ANSWER\r\n` },
      { kind: 'toolResult', id: 'a#1.0', ok }
    ])
    expect(t.peers()).toEqual([])
  })

  it('결과 메시지를 안내보다 먼저 읽어도 끝난다', () => {
    const t = setup()
    t.spawn('root', 'a', 'Alpha Keeper')
    t.message('a', 'a/task-2', done(0), 31)
    t.step('a', planner(1, [command]))
    t.step('a', running)
    t.subs.scan()
    expect(results(t.events).map((e) => e.kind)).toEqual(['shellOutput', 'toolResult'])
  })
})

describe('AgySubagents 취소·거절된 CLI 호출(agy 1.6.3 실제 기록)', () => {
  const command = { name: 'run_command', args: { CommandLine: 'codex exec "SLOW job"', WaitMsBeforeAsync: 500, toolSummary: 'test' } }
  const running = { step_index: 2, source: 'MODEL', type: 'GENERIC', status: 'RUNNING', created_at: '2026-12-26T06:41:31Z', content: 'Created At: x\nTool is running as a background task with task id: a/task-2\nTask Description: codex exec "SLOW job"' }
  const canceled = 'Task id "a/task-2" was canceled with result:\nTool execution was canceled\nLog: file:///C:/tmp/task-2.log'
  const stopped = [
    { kind: 'shellOutput', id: 'a#1.0', text: '', background: 'a/task-2' },
    { kind: 'shellDone', taskId: 'a/task-2', status: 'stopped', outputFile: '' },
    { kind: 'toolResult', id: 'a#1.0' }
  ]
  const results = (events: AgentEvent[]) => events.filter((e) => e.kind === 'shellOutput' || e.kind === 'shellDone' || e.kind === 'toolResult')
  const started = () => {
    const t = setup()
    t.spawn('root', 'a', 'Alpha Keeper')
    t.step('a', planner(1, [command]))
    t.step('a', running)
    t.subs.scan()
    return t
  }

  it('취소(manage_task kill)는 중지로 끝내고 안내문을 응답으로 내지 않는다', () => {
    const t = started()
    t.message('a', 'a/task-2', canceled, 45)
    t.subs.scan()
    expect(results(t.events)).toEqual(stopped)
  })

  it('백그라운드 작업을 모두 멈췄다는 알림도 중지로 끝낸다', () => {
    const t = started()
    t.message('a', 'system', '[Notice] All your subagents and background tasks have been stopped due to server restart. If you want a subagent to continue working, it needs to be revived by sending it a new message.', 45)
    t.subs.scan()
    expect(results(t.events)).toEqual(stopped)
  })

  it.each(['ERROR', 'INVALID'])('%s(거절·잘못된 호출)는 실패이고 안내문을 출력으로 내지 않는다', (status) => {
    const t = setup()
    t.spawn('root', 'a', 'Alpha Keeper')
    t.step('a', planner(1, [command]))
    t.step('a', generic(2, 'Encountered error in step execution: permission check failed for command "codex exec": user denied permission to run command:', { status }))
    t.subs.scan()
    expect(results(t.events)).toEqual([{ kind: 'toolResult', id: 'a#1.0', ok: false, notRun: true }])
  })
})
