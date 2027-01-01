/** 도구 호출 입력의 펼침 표시용 순수 함수: 입력 압축, JSON 포맷, 줄 단위 diff */

export interface DiffLine {
  type: 'add' | 'del' | 'ctx'
  text: string
}

import { isObj } from './guards'

/** 저장·전송하는 입력의 문자열 하나당 최대 길이 */
const MAX_FIELD = 6000
/** LCS 표 크기 상한(넘으면 통째 삭제+추가로 표시) */
const MAX_CELLS = 4_000_000

/** 입력 객체를 보존하되, 긴 문자열은 잘라 저장 용량을 제한한다 */
export function compactInput(input: unknown): unknown {
  if (typeof input === 'string') return input.length > MAX_FIELD ? input.slice(0, MAX_FIELD) + '…' : input
  if (Array.isArray(input)) return input.map(compactInput)
  if (isObj(input)) return Object.fromEntries(Object.entries(input).map(([k, v]) => [k, compactInput(v)]))
  return input
}

/** 다른 에이전트에게 본문을 보내는 도구(Claude·Codex·agy). 본문은 그 대화에서 답변을 대신하므로 자르지 않는다 */
const SEND_TOOLS = new Set(['SubagentHandback', 'SendMessage', 'send_message'])

/** 도구 호출의 저장·전송용 입력 */
export function toolInput(name: string, input: unknown): unknown {
  return SEND_TOOLS.has(name) ? input : compactInput(input)
}

/** 전송 도구가 보내는 본문(아니면 undefined) */
export function sentBody(name: string | undefined, input: unknown): string | undefined {
  if (!name || !SEND_TOOLS.has(name) || !isObj(input)) return undefined
  return str(input.message) ?? str(input.Message)
}

function truncate(s: string, max: number): string {
  return s.length > max ? s.slice(0, max) + '…' : s
}

/** 도구 호출을 사람이 읽을 한 줄로 */
export function summarizeToolInput(name: string, input: unknown): string {
  if (!isObj(input)) return ''
  const pick = (key: string): string | undefined => (typeof input[key] === 'string' ? (input[key] as string) : undefined)
  const primary = pick('file_path') ?? pick('notebook_path') ?? pick('command') ?? pick('pattern') ?? pick('path') ?? pick('url')
  if (primary !== undefined) return truncate(primary, 160)
  try {
    return truncate(JSON.stringify(input), 160)
  } catch {
    return name
  }
}

/** 입력 전체를 들여쓴 JSON으로 */
export function formatInput(input: unknown): string {
  if (input === undefined) return ''
  try {
    return JSON.stringify(input, null, 2) ?? ''
  } catch {
    return String(input)
  }
}

/** 줄 단위 diff(공통 앞뒤 제거 후 LCS) */
export function diffLines(oldText: string, newText: string): DiffLine[] {
  const a = oldText === '' ? [] : oldText.split('\n')
  const b = newText === '' ? [] : newText.split('\n')
  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start++
  let endA = a.length
  let endB = b.length
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--
    endB--
  }
  const midA = a.slice(start, endA)
  const midB = b.slice(start, endB)
  const out: DiffLine[] = a.slice(0, start).map((text) => ({ type: 'ctx', text }))
  if (midA.length * midB.length > MAX_CELLS) {
    out.push(...midA.map((text): DiffLine => ({ type: 'del', text })), ...midB.map((text): DiffLine => ({ type: 'add', text })))
  } else {
    const n = midA.length
    const m = midB.length
    const lcs: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0))
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) lcs[i][j] = midA[i] === midB[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1])
    let i = 0
    let j = 0
    while (i < n && j < m) {
      if (midA[i] === midB[j]) {
        out.push({ type: 'ctx', text: midA[i] })
        i++
        j++
      } else if (lcs[i + 1][j] >= lcs[i][j + 1]) out.push({ type: 'del', text: midA[i++] })
      else out.push({ type: 'add', text: midB[j++] })
    }
    while (i < n) out.push({ type: 'del', text: midA[i++] })
    while (j < m) out.push({ type: 'add', text: midB[j++] })
  }
  out.push(...a.slice(endA).map((text): DiffLine => ({ type: 'ctx', text })))
  return out
}

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined)

/** diff로 보여 줄 수 있는 도구 입력이면 줄 목록, 아니면 undefined */
export function toolDiff(name: string | undefined, input: unknown): DiffLine[] | undefined {
  if (!isObj(input)) return undefined
  const edit = (o: unknown): DiffLine[] | undefined => {
    if (!isObj(o)) return undefined
    const oldS = str(o.old_string)
    const newS = str(o.new_string)
    return oldS !== undefined && newS !== undefined ? diffLines(oldS, newS) : undefined
  }
  if (name === 'Edit') return edit(input)
  if (name === 'MultiEdit' && Array.isArray(input.edits) && input.edits.length > 0) {
    const parts = input.edits.map(edit)
    return parts.every((p) => p !== undefined) ? (parts as DiffLine[][]).flat() : undefined
  }
  const content = name === 'Write' ? str(input.content) : name === 'NotebookEdit' ? str(input.new_source) : undefined
  return content !== undefined ? diffLines('', content) : undefined
}
