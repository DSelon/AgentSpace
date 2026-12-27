import { describe, expect, it } from 'vitest'
import { applyEdit, buildView, clampFolds, displayedToFull, fullToDisplayed, normalizeEol, restoreEol, shiftHidden, visibleLines, type FoldRange } from './fold'

describe('visibleLines', () => {
  const folds = new Map<number, FoldRange>([
    [1, { start: 1, end: 6 }],
    [2, { start: 2, end: 4 }]
  ])
  it('접지 않으면 전부 보인다', () => {
    expect(visibleLines(8, folds, new Set())).toEqual([0, 1, 2, 3, 4, 5, 6, 7])
  })
  it('접으면 시작 줄만 남는다(닫는 줄은 시작 줄에 붙는다)', () => {
    expect(visibleLines(8, folds, new Set([1]))).toEqual([0, 1, 7])
  })
  it('안쪽 접기는 바깥이 펼쳐졌을 때만 영향', () => {
    expect(visibleLines(8, folds, new Set([2]))).toEqual([0, 1, 2, 5, 6, 7])
  })
  it('접었다 펼치면 원래대로', () => {
    const f = new Set([1])
    f.delete(1)
    expect(visibleLines(8, folds, f)).toHaveLength(8)
  })
})


describe('buildView / applyEdit', () => {
  const full = ['function f() {', '  a()', '  b()', '}', 'const x = {', '  k: 1,', '  j: 2', '}'].join('\n')
  const hidden = new Map<number, FoldRange>([[0, { start: 0, end: 3 }]])

  it('접힌 구간은 닫는 줄을 이어 붙여 한 줄로 보인다', () => {
    const v = buildView(full, hidden)
    expect(v.text.split('\n')).toEqual(['function f() { ⋯ }', 'const x = {', '  k: 1,', '  j: 2', '}'])
    expect(v.visible).toEqual([0, 4, 5, 6, 7])
  })
  it('접지 않으면 원문 그대로', () => {
    expect(buildView(full, new Map()).text).toBe(full)
  })
  it('위치 변환은 서로 되돌아간다', () => {
    const v = buildView(full, hidden)
    const tail = v.text.indexOf('const')
    expect(displayedToFull(v, tail)).toBe(full.indexOf('const'))
    expect(fullToDisplayed(v, full.indexOf('const'))).toBe(tail)
    expect(fullToDisplayed(v, full.indexOf('a()'))).toBe(v.segs[0].d0) // 숨겨진 안쪽 → 접힌 자리
  })
  it('접힌 구간 바깥 편집은 원문에 그대로 반영', () => {
    const v = buildView(full, hidden)
    const next = v.text.replace('const x', 'const xy')
    const r = applyEdit(full, v, next)
    expect('text' in r && r.text).toBe(full.replace('const x', 'const xy'))
  })
  it('시작 줄 글자를 고쳐도 숨겨진 내용은 그대로', () => {
    const v = buildView(full, hidden)
    const r = applyEdit(full, v, v.text.replace('function f', 'function g'))
    expect('text' in r && r.text).toBe(full.replace('function f', 'function g'))
  })
  it('접힌 자리 일부를 지우면 편집 대신 펼치기', () => {
    const v = buildView(full, hidden)
    const i = v.text.indexOf('⋯')
    expect(applyEdit(full, v, v.text.slice(0, i) + v.text.slice(i + 1))).toEqual({ unfold: 0 })
  })
  it('접힌 자리를 통째로 덮어쓰면 숨겨진 내용도 함께 바뀐다', () => {
    const v = buildView(full, hidden)
    const r = applyEdit(full, v, 'X')
    expect('text' in r && r.text).toBe('X')
  })
  it('줄을 추가하면 아래 접힌 구간 번호가 따라 움직인다', () => {
    const h = new Map<number, FoldRange>([[4, { start: 4, end: 7 }]])
    const v = buildView(full, h)
    const next = v.text.replace('function f() {', 'function f() {\nq()')
    const r = applyEdit(full, v, next)
    if (!('text' in r)) throw new Error('unexpected')
    expect(shiftHidden(full, h, r.from, r.to, r.inserted).get(5)).toEqual({ start: 5, end: 8 })
  })
  it('닫는 괄호 앞에 줄을 넣으면 닫는 줄이 따라 내려간다', () => {
    const v = buildView(full, hidden)
    const k = v.text.indexOf('}')
    const r = applyEdit(full, v, v.text.slice(0, k) + '\n' + v.text.slice(k))
    if (!('text' in r)) throw new Error('unexpected')
    expect(shiftHidden(full, hidden, r.from, r.to, r.inserted).get(0)).toEqual({ start: 0, end: 4 })
  })
})

describe('접힌 자리 앞뒤 입력(커서 기준)', () => {
  const full = ['function f() {', '  a()', '  b()', '}', 'end'].join('\n')
  const hidden = new Map<number, FoldRange>([[0, { start: 0, end: 3 }]])
  const v = buildView(full, hidden)
  const d0 = v.segs[0].d0
  const d1 = v.segs[0].d1
  const at = (s: string, i: number, ins: string): string => s.slice(0, i) + ins + s.slice(i)

  it('d0에서 스페이스: 시작 줄 끝에 들어가고 접힘 유지', () => {
    const r = applyEdit(full, v, at(v.text, d0, ' '), d0 + 1)
    if (!('text' in r)) throw new Error('unexpected')
    expect(r.text).toBe(full.replace('f() {', 'f() { '))
    expect(r.reveal).toBeUndefined()
    expect(buildView(r.text, shiftHidden(full, hidden, r.from, r.to, r.inserted)).text).toBe(at(v.text, d0, ' '))
  })
  it('d0에서 Enter: 원문에 적용하고 그 구간을 펼치라고 알림', () => {
    const r = applyEdit(full, v, at(v.text, d0, '\n'), d0 + 1)
    if (!('text' in r)) throw new Error('unexpected')
    expect(r.text).toBe(full.replace('f() {', 'f() {\n'))
    expect(r.reveal).toBe(0)
  })
  it('d1에서 Enter도 펼치라고 알림', () => {
    const r = applyEdit(full, v, at(v.text, d1, '\n'), d1 + 1)
    expect('text' in r && r.reveal).toBe(0)
  })
  it('접힌 자리 바로 뒤에서 지우면 펼치기', () => {
    expect(applyEdit(full, v, v.text.slice(0, d1 - 1) + v.text.slice(d1), d1 - 1)).toEqual({ unfold: 0 })
  })
})

describe('} else { 연쇄 접기', () => {
  const full = ['if (a) {', '  x()', '} else {', '  y()', '}', 'end'].join('\n')
  const both = new Map<number, FoldRange>([
    [0, { start: 0, end: 2 }],
    [2, { start: 2, end: 4 }]
  ])
  it('둘 다 접으면 한 줄로 이어 보인다', () => {
    const v = buildView(full, both)
    expect(v.text).toBe('if (a) { ⋯ } else { ⋯ }\nend')
    expect(v.visible).toEqual([0, 5])
    expect(visibleLines(6, both, new Set([0, 2]))).toEqual([0, 5])
  })
  it('위치 변환과 바깥 편집이 원문을 보존한다', () => {
    const v = buildView(full, both)
    expect(displayedToFull(v, v.text.indexOf('end'))).toBe(full.indexOf('end'))
    expect(displayedToFull(v, v.text.indexOf('else'))).toBe(full.indexOf('else'))
    const r = applyEdit(full, v, v.text.replace('else', 'elsee'), v.text.indexOf('else') + 5)
    expect('text' in r && r.text).toBe(full.replace('else', 'elsee'))
  })
  it('두 번째 접힌 자리 일부를 지우면 그 구간만 펼치기', () => {
    const v = buildView(full, both)
    const i = v.text.lastIndexOf('⋯')
    expect(applyEdit(full, v, v.text.slice(0, i) + v.text.slice(i + 1), i)).toEqual({ unfold: 2 })
  })
})

describe('CRLF 파일', () => {
  const raw = 'function f() {\r\n  a()\r\n  b()\r\n}\r\nconst x = {\r\n  k: 1,\r\n  j: 2\r\n}\r\nend'
  const hidden = new Map<number, FoldRange>([
    [0, { start: 0, end: 3 }],
    [4, { start: 4, end: 7 }]
  ])
  it('접은 채 바깥 편집 후 저장해도 숨긴 줄과 CRLF가 남는다', () => {
    const { text, eol } = normalizeEol(raw)
    expect(eol).toBe('\r\n')
    const v = buildView(text, hidden)
    expect(v.text).not.toContain('\r')
    const next = v.text + 'Q'
    const r = applyEdit(text, v, next, next.length)
    if (!('text' in r)) throw new Error('unexpected')
    expect(restoreEol(r.text, eol)).toBe(raw + 'Q')
  })
  it('편집하지 않으면 원문 그대로 되돌아간다', () => {
    const { text, eol } = normalizeEol(raw)
    expect(restoreEol(text, eol)).toBe(raw)
    expect(normalizeEol('a\nb')).toEqual({ text: 'a\nb', eol: '\n' })
  })
})

describe('접힌 시작 줄의 여는 괄호 앞에서 줄 수 변화', () => {
  const full = ['function f() {', '  a()', '}', 'end'].join('\n')
  const hidden = new Map<number, FoldRange>([[0, { start: 0, end: 2 }]])
  const shiftAt = (from: number, ins: string): Map<number, FoldRange> => shiftHidden(full, hidden, from, from, ins)
  it('0열에 줄바꿈: 접힘이 다음 줄로 따라간다', () => {
    expect(shiftAt(0, '\n').get(1)).toEqual({ start: 1, end: 3 })
  })
  it('시작 줄 중간(여는 괄호 앞)에 줄바꿈: 접힘 유지', () => {
    expect(shiftAt('function'.length, '\n').get(1)).toEqual({ start: 1, end: 3 })
  })
  it('파일 맨 앞에 두 줄 삽입', () => {
    expect(shiftAt(0, '// h\n// i\n').get(2)).toEqual({ start: 2, end: 4 })
  })
  it('여는 괄호 뒤(줄 끝 d0)의 줄바꿈은 시작 줄 그대로', () => {
    expect(shiftAt('function f() {'.length, '\n').get(0)).toEqual({ start: 0, end: 3 })
  })
})

describe('연쇄 접기에서 앞 줄 삽입', () => {
  const full = ['if (a) {', '  x()', '} else {', '  y()', '}'].join('\n')
  const both = new Map<number, FoldRange>([
    [0, { start: 0, end: 2 }],
    [2, { start: 2, end: 4 }]
  ])
  it('0열 줄바꿈: 두 구간 모두 한 줄씩 내려가고 화면은 그대로 이어진다', () => {
    const h = shiftHidden(full, both, 0, 0, '\n')
    expect([...h]).toEqual([
      [1, { start: 1, end: 3 }],
      [3, { start: 3, end: 5 }]
    ])
    expect(buildView('\n' + full, h).text).toBe('\nif (a) { ⋯ } else { ⋯ }')
  })
})

describe('clampFolds (파일이 밖에서 바뀌어 줄이 줄어든 경우)', () => {
  const stale = new Map<number, FoldRange>([[0, { start: 0, end: 6 }]])
  const shorter = ['function f() {', '  a()', '}'].join('\n') // 에이전트가 파일을 옮기거나 고쳐 3줄로 줄었다

  it('거르지 않으면 buildView가 없는 줄을 읽어 예외를 던진다(화면 전체 소실의 원인)', () => {
    expect(() => buildView(shorter, stale)).toThrow()
  })
  it('줄 수를 벗어난 구간을 빼면 안전하게 그려진다', () => {
    const view = buildView(shorter, clampFolds(stale, shorter.split('\n').length))
    expect(view.text).toBe(shorter)
  })
  it('범위 안의 구간은 그대로 둔다(같은 객체)', () => {
    const ok = new Map<number, FoldRange>([[0, { start: 0, end: 2 }]])
    expect(clampFolds(ok, 3)).toBe(ok)
  })
})
