import { useEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react'

const SUGGEST_MAX = 8
const WORD = /[A-Za-z_$][\w$]*/g
const KEYWORDS = ['async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue', 'default', 'else', 'export', 'extends', 'false', 'finally', 'for', 'function', 'if', 'import', 'interface', 'let', 'new', 'null', 'private', 'public', 'readonly', 'return', 'static', 'switch', 'this', 'throw', 'true', 'try', 'type', 'undefined', 'var', 'void', 'while', 'yield', 'def', 'elif', 'from', 'lambda', 'None', 'pass', 'self', 'print', 'string', 'number', 'boolean']

interface Suggest {
  items: string[]
  index: number
  /** 접두어 시작 위치(글자 인덱스) */
  start: number
  /** 접두어 길이 */
  plen: number
  left: number
  top: number
  /** 커서 줄의 위쪽 y(팝업을 위로 띄울 때 사용) */
  lineTop: number
}

/** 커서 앞의 단어(접두어)와 시작 위치. 커서가 단어 중간이면 없음 */
function wordBefore(text: string, caret: number): { prefix: string; start: number } | undefined {
  const m = /[A-Za-z_$][\w$]*$/.exec(text.slice(0, caret))
  if (!m || m[0].length < 2 || /[\w$]/.test(text[caret] ?? '')) return undefined
  return { prefix: m[0], start: caret - m[0].length }
}

/** 문서 안의 단어와 기본 키워드 중 접두어로 시작하는 후보 */
function candidates(text: string, prefix: string, start: number): string[] {
  const lower = prefix.toLowerCase()
  const seen = new Set<string>()
  const out: string[] = []
  const add = (w: string): void => {
    if (w.length > prefix.length && w.toLowerCase().startsWith(lower) && !seen.has(w)) {
      seen.add(w)
      out.push(w)
    }
  }
  for (const m of text.matchAll(WORD)) if (m.index !== start) add(m[0])
  for (const k of KEYWORDS) add(k)
  return out.sort((a, b) => a.length - b.length || a.localeCompare(b)).slice(0, SUGGEST_MAX)
}

/** 코드 편집기의 단어 추천 팝업: 열기·고르기·키 처리와 위치. inputRef는 편집 중인 textarea */
export function useCodeSuggest(inputRef: RefObject<HTMLTextAreaElement | null>) {
  const [suggest, setSuggest] = useState<Suggest>()
  const closeSuggest = (): void => setSuggest(undefined)

  /** 입력 직후 커서 위치 기준으로 추천을 갱신한다. 글자 폭은 고정폭 글꼴이라 열×폭으로 위치를 구한다. */
  const refreshSuggest = (el: HTMLTextAreaElement): void => {
    const caret = el.selectionStart
    const w = el.selectionEnd === caret ? wordBefore(el.value, caret) : undefined
    const items = w ? candidates(el.value, w.prefix, w.start) : []
    if (!w || items.length === 0) return closeSuggest()
    const ctx = document.createElement('canvas').getContext('2d')!
    ctx.font = getComputedStyle(el).font
    const before = el.value.slice(0, w.start)
    const line = before.split('\n').length - 1
    const lineText = before.slice(before.lastIndexOf('\n') + 1)
    let col = ''
    for (const ch of lineText) col += ch === '\t' ? ' '.repeat(2 - (col.length % 2)) : ch // tab-size 2 탭 정지 기준
    const px = ctx.measureText(col).width
    setSuggest({ items, index: 0, start: w.start, plen: w.prefix.length, left: 12 + px, top: 6 + (line + 1) * 20, lineTop: 6 + line * 20 })
  }

  const accept = (word: string): void => {
    const el = inputRef.current
    if (!el || !suggest) return
    el.setSelectionRange(suggest.start, el.selectionStart)
    document.execCommand('insertText', false, word) // 실행 취소(Ctrl+Z)가 유지되도록 입력으로 넣는다
    closeSuggest()
  }

  // 팝업이 보이는 영역 아래로 넘치면 줄 위쪽에 띄운다.
  const popRef = useRef<HTMLDivElement>(null)
  const [above, setAbove] = useState(false)
  const [shiftX, setShiftX] = useState(0)
  useEffect(() => {
    const pop = popRef.current
    const scroller = pop?.closest('.code-edit')
    if (!pop || !scroller) return
    const r = pop.getBoundingClientRect()
    const sr = scroller.getBoundingClientRect()
    setAbove(r.bottom > sr.bottom && r.height + 26 < r.top - sr.top)
    // 오른쪽으로 넘치면 보이는 영역 안으로 왼쪽으로 당긴다.
    const natural = r.left - shiftX
    setShiftX(Math.min(0, Math.max(sr.right - 8 - (natural + r.width), sr.left + 40 - natural)))
  }, [suggest?.start, suggest?.left, suggest?.items.length])

  /** 팝업이 열려 있을 때의 키 처리. 여기서 처리했으면 true */
  const onSuggestKey = (e: KeyboardEvent): boolean => {
    if (!suggest || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return false
    const n = suggest.items.length
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      setSuggest({ ...suggest, index: (suggest.index + (e.key === 'ArrowDown' ? 1 : n - 1)) % n })
      return true
    }
    if (e.key === 'Tab') {
      e.preventDefault()
      accept(suggest.items[suggest.index])
      return true
    }
    if (e.key === 'Escape') {
      e.preventDefault()
      closeSuggest()
      return true
    }
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'Home' || e.key === 'End') closeSuggest()
    return false
  }

  const popStyle = suggest && { left: suggest.left + shiftX, top: above ? undefined : suggest.top, bottom: above ? `calc(100% - ${suggest.lineTop}px)` : undefined }

  return { suggest, popRef, popStyle, refreshSuggest, closeSuggest, accept, onSuggestKey }
}
