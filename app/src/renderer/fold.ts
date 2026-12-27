export interface FoldRange {
  /** 접기 표시가 붙는 줄(0부터) */
  start: number
  /** 짝이 되는 닫는 괄호가 있는 줄. start+1 ~ end 줄이 접히고, 닫는 줄의 내용은 시작 줄 끝에 이어 붙는다. */
  end: number
}

/** 접힌 구간(시작 줄 ~ 닫는 줄)을 건너뛰고 화면에 보이는 줄 번호(0부터) 목록. 접힌 시작 줄은 닫는 줄 내용을 이어서 '{ ⋯ }'로 보인다. */
export function visibleLines(count: number, folds: Map<number, FoldRange>, folded: Set<number>): number[] {
  const out: number[] = []
  for (let i = 0; i < count; i++) {
    out.push(i)
    // 닫는 줄은 시작 줄 뒤에 붙여 한 줄로 그리므로 건너뛴다. 닫는 줄이 또 접힌 시작 줄이면('} else {') 이어서 건너뛴다.
    for (let f = folds.get(i); f && folded.has(i) && f.end > i; f = folds.get(i)) i = f.end
  }
  return out
}

/** 접힌 자리에 보이는 표시 */
export const PLACEHOLDER = ' ⋯ '

/** 화면 글자 [d0, d1)(표시 자리)이 원문 [f0, f1)(숨겨진 줄들)을 대신한다. */
export interface Seg {
  line: number
  d0: number
  d1: number
  f0: number
  f1: number
}

export interface FoldView {
  /** 편집 창(textarea)에 보이는 글자: 접힌 구간이 ' ⋯ '로 줄어든 문서 */
  text: string
  /** 화면에 드러나는(바깥 것이 접히지 않은) 접힌 구간들. 화면 글자 순서 */
  segs: Seg[]
  /** 화면에 보이는 줄(원문 줄 번호, 0부터) */
  visible: number[]
}

const indentOf = (line: string): number => line.length - line.replace(/^[ \t]+/, '').length

/**
 * 줄 수(count)를 벗어난 접힌 구간을 뺀다. 파일이 밖에서 바뀌어(에이전트가 옮기거나 고침) 줄이 줄면
 * 이전 내용 기준의 구간이 남아 buildView가 없는 줄을 읽다 예외를 던지고 화면 전체가 사라지는 것을 막는다.
 */
export function clampFolds(hidden: Map<number, FoldRange>, count: number): Map<number, FoldRange> {
  for (const [start, f] of hidden) {
    if (start >= count || f.end >= count || f.end <= start) {
      const next = new Map(hidden)
      for (const [s, g] of hidden) if (s >= count || g.end >= count || g.end <= s) next.delete(s)
      return next
    }
  }
  return hidden
}

/** 원문과 접힌 구간으로 화면 글자를 만든다. 안쪽에서 접힌 것은 바깥이 접히면 가려진다. */
export function buildView(full: string, hidden: Map<number, FoldRange>): FoldView {
  const lines = full.split('\n')
  const visible = visibleLines(lines.length, hidden, new Set(hidden.keys()))
  if (hidden.size === 0) return { text: full, segs: [], visible }
  const starts: number[] = []
  let at = 0
  for (const l of lines) {
    starts.push(at)
    at += l.length + 1
  }
  const segs: Seg[] = []
  let text = ''
  visible.forEach((i, k) => {
    if (k > 0) text += '\n'
    text += lines[i]
    // 닫는 줄이 다시 접힌 시작 줄이면('} else {') 그 구간도 이어서 붙인다.
    for (let j = i, fold = hidden.get(j); fold && fold.end > j; j = fold.end, fold = hidden.get(j)) {
      const d0 = text.length
      text += PLACEHOLDER + lines[fold.end].slice(indentOf(lines[fold.end]))
      segs.push({ line: j, d0, d1: d0 + PLACEHOLDER.length, f0: starts[j] + lines[j].length, f1: starts[fold.end] + indentOf(lines[fold.end]) })
    }
  })
  return { text, segs, visible }
}

/** 화면 글자 위치 → 원문 위치. 접힌 자리 안쪽이면 숨겨진 구간의 시작 */
export function displayedToFull(view: FoldView, d: number): number {
  let shift = 0
  for (const s of view.segs) {
    if (d <= s.d0) break
    if (d < s.d1) return s.f0
    shift = s.f1 - s.d1
  }
  return d + shift
}

/** 원문 위치 → 화면 글자 위치. 숨겨진 구간 안쪽이면 접힌 자리의 시작 */
export function fullToDisplayed(view: FoldView, f: number): number {
  let shift = 0
  for (const s of view.segs) {
    if (f <= s.f0) break
    if (f < s.f1) return s.d0
    shift = s.f1 - s.d1
  }
  return f - shift
}

/** reveal: 편집은 적용하고 펼칠 구간(접힌 자리 바로 앞뒤에 줄바꿈을 넣어 새 줄이 숨겨진 쪽에 생길 때) */
export type EditResult = { text: string; from: number; to: number; inserted: string; reveal?: number } | { unfold: number }

/**
 * 접힌 화면에서 한 편집(화면 글자 old → next)을 원문에 옮긴다.
 * 접힌 자리(' ⋯ ')를 일부만 건드리는 편집은 적용하지 않고 그 구간을 펼치라고 알린다(숨겨진 내용을 잃지 않도록).
 * caret(편집 뒤 selectionStart)이 있으면 글자 비교만으로는 모호한 편집 위치(' ⋯ ' 바로 앞 스페이스 등)를 커서로 정한다.
 * from/to는 바뀐 원문 범위, inserted는 그 자리에 들어간 글자.
 */
export function applyEdit(full: string, view: FoldView, next: string, caret?: number): EditResult {
  const old = view.text
  const k = next.length - old.length
  let p = -1
  let oldEnd = 0
  let newEnd = 0
  if (caret !== undefined) {
    if (k > 0 && caret - k >= 0 && old.slice(0, caret - k) === next.slice(0, caret - k) && old.slice(caret - k) === next.slice(caret)) {
      p = caret - k // 커서 앞 k글자 입력
      oldEnd = p
      newEnd = caret
    } else if (k < 0 && old.slice(0, caret) === next.slice(0, caret) && old.slice(caret - k) === next.slice(caret)) {
      p = caret // 커서 뒤 -k글자 삭제
      oldEnd = caret - k
      newEnd = caret
    }
  }
  if (p < 0) {
    p = 0
    const max = Math.min(old.length, next.length)
    while (p < max && old[p] === next[p]) p++
    let s = 0
    while (s < max - p && old[old.length - 1 - s] === next[next.length - 1 - s]) s++
    oldEnd = old.length - s
    newEnd = next.length - s
  }
  for (const g of view.segs) {
    const inside = p === oldEnd ? p > g.d0 && p < g.d1 : p < g.d1 && oldEnd > g.d0 && !(p <= g.d0 && oldEnd >= g.d1)
    if (inside) return { unfold: g.line }
  }
  const from = displayedToFull(view, p)
  const to = displayedToFull(view, oldEnd)
  const inserted = next.slice(p, newEnd)
  const text = full.slice(0, from) + inserted + full.slice(to)
  const edge = p === oldEnd && inserted.includes('\n') ? view.segs.find((g) => p === g.d0 || p === g.d1) : undefined
  return edge ? { text, from, to, inserted, reveal: edge.line } : { text, from, to, inserted }
}

/** 원문 줄바꿈을 '\n'으로 맞춘다. 편집 창(textarea)이 줄바꿈을 '\n'으로 바꾸므로 접힌 화면과 원문 위치가 어긋나지 않게 한다. eol은 저장 때 되돌릴 원래 줄바꿈 */
export function normalizeEol(raw: string): { text: string; eol: string } {
  const eol = raw.includes('\r\n') ? '\r\n' : raw.includes('\r') ? '\r' : '\n'
  return { text: eol === '\n' ? raw : raw.replace(/\r\n?/g, '\n'), eol }
}

/** normalizeEol로 맞춘 글자를 원래 줄바꿈으로 되돌린다 */
export const restoreEol = (text: string, eol: string): string => (eol === '\n' ? text : text.replace(/\n/g, eol))

const countNl = (s: string): number => {
  let n = 0
  for (let i = s.indexOf('\n'); i >= 0; i = s.indexOf('\n', i + 1)) n++
  return n
}

/**
 * 편집으로 줄 수가 바뀌었을 때 접힌 구간의 줄 번호를 따라 옮긴다(편집은 접힌 구간 바깥에서만 일어난다).
 * 편집이 접힌 구간을 통째로 지우면 그 구간은 버린다.
 */
export function shiftHidden(oldFull: string, hidden: Map<number, FoldRange>, from: number, to: number, inserted: string): Map<number, FoldRange> {
  const delta = countNl(inserted) - countNl(oldFull.slice(from, to))
  if (delta === 0 || hidden.size === 0) return hidden
  const lines = oldFull.split('\n')
  const starts: number[] = []
  let at = 0
  for (const l of lines) {
    starts.push(at)
    at += l.length + 1
  }
  const lineOfFrom = countNl(oldFull.slice(0, from))
  const out = new Map<number, FoldRange>()
  for (const [s, r] of hidden) {
    const f0 = starts[s] + lines[s].length
    const f1 = starts[r.end] + indentOf(lines[r.end])
    if (from < f0 && to >= f1) continue
    if (to <= f0) {
      // 시작 줄 안이라도 여는 괄호 앞에서 줄 수가 바뀌면 괄호가 있는 줄이 따라 움직인다(괄호 뒤나 줄 끝 d0의 편집은 그대로).
      const moves = lineOfFrom < s || (from < f0 && /[{[(]/.test(lines[s].slice(from - starts[s])))
      const ns = moves ? s + delta : s
      out.set(ns, { start: ns, end: r.end + delta })
    } else if (from <= f1) out.set(s, { start: s, end: r.end + delta })
    else out.set(s, r)
  }
  return out
}
