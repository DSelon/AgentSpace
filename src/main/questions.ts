import type { PermissionResult } from '@anthropic-ai/claude-agent-sdk'
import type { QuestionAnswer, QuestionItem, QuestionRequest } from '../shared/types'

interface Entry {
  req: QuestionRequest
  input: Record<string, unknown>
  /** 서브에이전트가 한 질문이면 그 서브에이전트 id */
  sub?: string
  /** 질문 문구 -> 선택지 preview(있는 것만) */
  previews: Map<string, Map<string, string>>
  resolve(r: PermissionResult): void
}

const SKIP_MESSAGE = '사용자가 질문을 건너뛰었습니다.'
/** 건너뛰었을 때 대화에 남기는 사용자 말풍선 */
export const SKIPPED_TEXT = '질문을 건너뛰었습니다.'

/** 사용자가 고른 답을 대화에 남길 글로. 질문이 하나면 답만, 여럿이면 줄마다 '질문 → 답' */
export function answerText(questions: QuestionItem[], answer: QuestionAnswer): string {
  const picks = questions.map((_, i) => (answer?.[i] ?? []).filter((s) => s.trim() !== '').join(', '))
  if (questions.length === 1) return picks[0]
  return questions.map((q, i) => `${q.question} → ${picks[i]}`).join('\n')
}

/** 질문 내용을 대화에 남길 글로. 질문이 여럿이면 줄마다 */
export function questionText(questions: QuestionItem[]): string {
  return questions.map((q) => q.question).join('\n')
}

/** AskUserQuestion 입력에서 화면에 보일 질문 목록을 뽑는다. 형식이 맞지 않는 항목은 버린다 */
export function parseQuestions(input: Record<string, unknown>): QuestionItem[] {
  const raw = Array.isArray(input.questions) ? (input.questions as unknown[]) : []
  const out: QuestionItem[] = []
  for (const q of raw) {
    if (out.length >= 4) break
    const o = q as Record<string, unknown> | null
    if (!o || typeof o.question !== 'string' || !Array.isArray(o.options)) continue
    const options = (o.options as Record<string, unknown>[])
      .filter((x) => x && typeof x.label === 'string')
      .map((x) => ({ label: x.label as string, description: typeof x.description === 'string' ? x.description : '' }))
    out.push({ question: o.question, header: typeof o.header === 'string' ? o.header : '', multiSelect: o.multiSelect === true, options })
  }
  return out
}

/** 에이전트별 질문(AskUserQuestion) 대기열. canUseTool이 요청을 올리고, UI 응답·중단·종료가 결과를 정한다 */
export class QuestionQueue {
  private map = new Map<string, Entry[]>()
  private seq = 0
  constructor(
    private onChange: (agentId: string) => void,
    /** 사용자가 답하거나 건너뛰었을 때(중단·종료로 정리된 경우는 아님). sub: 서브에이전트가 한 질문이면 그 id */
    private onAnswered: (agentId: string, text: string, sub?: string) => void = () => undefined,
    /** 유효한 질문이 대기열에 들어갔을 때. sub: 서브에이전트가 한 질문이면 그 id */
    private onAsked: (agentId: string, text: string, sub?: string) => void = () => undefined
  ) {}

  list(agentId: string): QuestionRequest[] {
    return (this.map.get(agentId) ?? []).map((e) => e.req)
  }

  request(agentId: string, input: Record<string, unknown>, opts: { signal?: AbortSignal; sub?: string } = {}): Promise<PermissionResult> {
    return new Promise((resolve) => {
      const questions = parseQuestions(input)
      if (opts.signal?.aborted || questions.length === 0) return resolve({ behavior: 'deny', message: questions.length === 0 ? '질문 형식이 올바르지 않습니다.' : SKIP_MESSAGE })
      const previews = new Map<string, Map<string, string>>()
      for (const q of input.questions as { question: string; options: { label: string; preview?: string }[] }[]) {
        const m = new Map<string, string>()
        for (const op of q.options ?? []) if (typeof op?.preview === 'string') m.set(op.label, op.preview)
        if (m.size > 0) previews.set(q.question, m)
      }
      const entry: Entry = { req: { id: `${agentId}:q${++this.seq}`, questions }, input, previews, resolve, ...(opts.sub ? { sub: opts.sub } : {}) }
      const list = this.map.get(agentId) ?? []
      list.push(entry)
      this.map.set(agentId, list)
      opts.signal?.addEventListener('abort', () => this.settle(agentId, entry, { behavior: 'deny', message: SKIP_MESSAGE }), { once: true })
      this.onAsked(agentId, questionText(questions), opts.sub)
      this.onChange(agentId)
    })
  }

  /** UI 응답. null은 건너뛰기. 이미 처리된 요청이면 false */
  answer(agentId: string, requestId: string, answer: QuestionAnswer): boolean {
    const entry = (this.map.get(agentId) ?? []).find((e) => e.req.id === requestId)
    if (!entry) return false
    if (!answer) {
      this.settle(agentId, entry, { behavior: 'deny', message: SKIP_MESSAGE })
      this.onAnswered(agentId, SKIPPED_TEXT, entry.sub)
      return true
    }
    const answers: Record<string, string> = {}
    const annotations: Record<string, { preview: string }> = {}
    entry.req.questions.forEach((q, i) => {
      const picked = (answer[i] ?? []).filter((s) => s.trim() !== '')
      answers[q.question] = picked.join(', ')
      const pv = picked.length === 1 ? entry.previews.get(q.question)?.get(picked[0]) : undefined
      if (pv !== undefined) annotations[q.question] = { preview: pv }
    })
    this.settle(agentId, entry, { behavior: 'allow', updatedInput: { ...entry.input, answers, ...(Object.keys(annotations).length > 0 ? { annotations } : {}) } })
    this.onAnswered(agentId, answerText(entry.req.questions, answer), entry.sub)
    return true
  }

  /** 중단·제거·종료·재시작: 남은 질문을 모두 건너뛰기로 정리한다 */
  clear(agentId: string): void {
    for (const e of [...(this.map.get(agentId) ?? [])]) this.settle(agentId, e, { behavior: 'deny', message: SKIP_MESSAGE })
  }

  private settle(agentId: string, entry: Entry, result: PermissionResult): void {
    const list = this.map.get(agentId)
    const i = list?.indexOf(entry) ?? -1
    if (!list || i < 0) return
    list.splice(i, 1)
    if (list.length === 0) this.map.delete(agentId)
    entry.resolve(result)
    this.onChange(agentId)
  }
}
