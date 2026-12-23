import type { AgentEvent } from '../../core/sdkMessages'
import type { FileService } from '../fileService'
import type { SubagentTracker } from '../subagentTracker'
import type { Located } from './types'

/** 훅이 없는 Codex·Antigravity의 도구 호출을 출력 이벤트로 파일 추적기에 알린다 */
export class StreamTools {
  /** 도구 항목 id -> 파일 추적기에 알린 호출 id들(항목이 끝나면 함께 끝낸다) */
  private calls = new Map<string, string[]>()

  constructor(
    private files: FileService,
    private subs: SubagentTracker
  ) {}

  /** 도구 항목 하나의 시작. 파일 변경(apply_patch)은 파일마다 쓰기 도구처럼 알린다 */
  start(loc: Located, ev: Extract<AgentEvent, { kind: 'tool' }>): void {
    if (!ev.id) return
    const subId = ev.sub ? this.subs.subIdOf(ev.sub) : undefined
    const calls: { tool: string; input: unknown; id: string }[] = [{ tool: ev.name, input: ev.input, id: ev.id }]
    if (ev.name === 'apply_patch') {
      const changes = (ev.input as { changes?: { path?: string; kind?: string }[] } | undefined)?.changes ?? []
      changes.forEach((c, i) => {
        if (c.path && c.kind !== 'delete') calls.push({ tool: c.kind === 'add' ? 'Write' : 'Edit', input: { file_path: c.path }, id: `${ev.id}#${i}` })
      })
    }
    this.calls.set(ev.id, calls.map((c) => c.id))
    for (const c of calls) this.files.onToolStart(loc.project, loc.agent, c.tool, c.input, c.id, subId)
  }

  end(itemId: string, ok: boolean): void {
    for (const id of this.calls.get(itemId) ?? []) this.files.onToolEnd(id, ok)
    this.calls.delete(itemId)
  }
}
