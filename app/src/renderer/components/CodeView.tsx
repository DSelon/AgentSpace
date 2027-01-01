import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { splitCodeLines } from '../codeLines'
import { applyEdit, buildView, clampFolds, displayedToFull, fullToDisplayed, PLACEHOLDER, shiftHidden, type FoldRange } from '../fold'
import { escapeHtml, highlightFile } from '../markdown'
import { useCodeSuggest } from '../useCodeSuggest'
import { Icon } from './Icons'

const HIGHLIGHT_DELAY = 150 // 입력이 멈춘 뒤 구문 강조를 다시 계산한다
const HIGHLIGHT_MAX_CHARS = 200_000 // 이보다 크거나 줄이 많으면 강조 없이 글자만 보여 입력이 즉시 반응하게 한다
const HIGHLIGHT_MAX_LINES = 5000

const EMPTY = new Map<number, FoldRange>()

interface Props {
  rel: string
  text: string
  onChange(text: string): void
  onSave(): void
  /** 파일을 처음 열 때 괄호 구간을 접어 둘지 */
  foldDefault: boolean
  /** 파일 첫 읽기가 끝났는지(기본값 접기는 그 뒤 첫 강조에서 한 번만 적용) */
  loaded: boolean
}

/**
 * 코드 편집기: 투명한 textarea 아래에 구문 강조 HTML을 같은 글꼴·간격으로 겹쳐 그린다.
 * 하나의 스크롤 영역 안에서 함께 움직이므로 스크롤·줄 번호가 어긋나지 않는다.
 */
export function CodeView({ rel, text, onChange, onSave, foldDefault, loaded }: Props) {
  const count = useMemo(() => {
    let n = 1
    for (let p = text.indexOf('\n'); p >= 0; p = text.indexOf('\n', p + 1)) n++
    return n
  }, [text])
  const heavy = text.length > HIGHLIGHT_MAX_CHARS || count > HIGHLIGHT_MAX_LINES
  // 강조는 입력이 멈춘 뒤에 갱신한다. 그동안은 같은 글자를 강조 없이 겹쳐 보여 어긋남/빈 글자가 없게 한다.
  const [settled, setSettled] = useState(text)
  useEffect(() => {
    if (heavy) return
    const id = setTimeout(() => setSettled(text), HIGHLIGHT_DELAY)
    return () => clearTimeout(id)
  }, [text, heavy])
  const highlighted = useMemo(() => (heavy ? '' : highlightFile(rel, settled)), [rel, settled, heavy])
  const inSync = !heavy && settled === text
  const code = useMemo(() => (inSync ? splitCodeLines(highlighted) : undefined), [inSync, highlighted])

  // 접힌 구간(시작 줄 → 범위). 접는 후보(code.folds)는 강조가 끝난 뒤에 알 수 있다.
  const [hidden, setHidden] = useState<Map<number, FoldRange>>(new Map())
  // 파일이 밖에서 바뀌어 줄이 줄었으면, 효과가 구간을 맞추기 전의 이번 렌더에서도 없는 줄을 읽지 않게 거른다
  const hiddenNow = useMemo(() => (heavy ? EMPTY : clampFolds(hidden, count)), [heavy, hidden, count])
  const view = useMemo(() => buildView(text, hiddenNow), [text, hiddenNow])
  // 마지막으로 반영한 접기 기본값. 파일을 처음 읽었을 때와 버튼으로 바꿀 때마다 현재 파일 전체에 적용한다.
  const appliedDefault = useRef<boolean | undefined>(undefined)
  useEffect(() => {
    if (!code) return
    // 편집으로 더는 접을 수 없게 된 구간은 풀고, 범위는 새로 계산한 값으로 맞춘다.
    setHidden((prev) => {
      let next = prev
      // 읽은 파일의 첫 강조와 기본값을 바꾼 때에만 적용한다(접을 블록이 없던 파일에 나중에 쓴 블록은 접지 않는다).
      if (loaded && appliedDefault.current !== foldDefault) {
        appliedDefault.current = foldDefault
        next = foldDefault ? new Map(code.folds) : new Map()
      }
      const synced = new Map<number, FoldRange>()
      for (const [start] of next) {
        const f = code.folds.get(start)
        if (f) synced.set(start, f)
      }
      const same = synced.size === prev.size && [...synced].every(([k, v]) => prev.get(k)?.end === v.end)
      return same ? prev : synced
    })
  }, [code, foldDefault, loaded])

  // 끝에 공백을 하나 붙여 마지막 빈 줄의 높이를 유지한다.
  const html = useMemo(() => {
    if (!inSync) return escapeHtml(view.text) + ' '
    if (hiddenNow.size === 0 || !code) return highlighted + ' '
    const at = (i: number): string => code.lines[i] ?? ''
    const parts = view.visible.map((i) => {
      let s = at(i)
      // 닫는 줄이 다시 접힌 시작 줄이면('} else {') 이어서 붙인다(buildView와 같은 규칙)
      for (let j = i, f = hiddenNow.get(j); f && f.end > j; j = f.end, f = hiddenNow.get(j)) {
        s += `<span class="fold-ph">${escapeHtml(PLACEHOLDER)}</span>` + at(f.end).replace(/^((?:<span[^>]*>)*)[ \t]+/, '$1')
      }
      return s
    })
    return parts.join('\n') + ' '
  }, [inSync, view, hiddenNow, code, highlighted])

  const inputRef = useRef<HTMLTextAreaElement>(null)

  // 접거나 펼치면 textarea 글자가 바뀌어 커서가 끝으로 튀므로, 원문 기준 위치를 기억했다가 새 화면 글자 위치로 되돌린다.
  const keepSel = useRef<[number, number] | undefined>(undefined)
  const rememberSel = (): void => {
    const el = inputRef.current
    if (el) keepSel.current = [displayedToFull(view, el.selectionStart), displayedToFull(view, el.selectionEnd)]
  }
  useLayoutEffect(() => {
    const el = inputRef.current
    const k = keepSel.current
    keepSel.current = undefined
    if (el && k) el.setSelectionRange(fullToDisplayed(view, k[0]), fullToDisplayed(view, k[1]))
  }, [view])
  const { suggest, popRef, popStyle, refreshSuggest, closeSuggest, accept, onSuggestKey } = useCodeSuggest(inputRef)
  const setFold = (line: number, folded: boolean): void => {
    rememberSel()
    closeSuggest()
    setHidden((prev) => {
      const next = new Map(prev)
      const f = code?.folds.get(line)
      if (!folded) next.delete(line)
      else if (f) next.set(line, f)
      return next
    })
  }

  return (
    <div className="code-edit">
      <div className="code-edit-body">
        <div className="code-gutter" aria-hidden onMouseDown={(e) => e.preventDefault()}>
          {view.visible.map((i) => {
            const closed = hiddenNow.has(i)
            const foldable = closed || (code?.folds.has(i) ?? false)
            return (
              <div key={i} className="gl">
                <span className="gn" style={{ minWidth: `${String(count).length}ch` }}>{i + 1}</span>
                <span className={foldable ? (closed ? 'gf closed' : 'gf') : 'gf none'} onClick={foldable ? () => setFold(i, !closed) : undefined}>
                  {foldable && <Icon name="chevron" size={11} />}
                </span>
              </div>
            )
          })}
        </div>
        <div className="code-stack">
          <pre className="code-hl hljs" aria-hidden dangerouslySetInnerHTML={{ __html: html }} />
          {suggest && (
            <div
              ref={popRef}
              className="suggest"
              style={popStyle}
              onMouseDown={(e) => e.preventDefault()}
            >
              {suggest.items.map((w, i) => (
                <div key={w} className={i === suggest.index ? 'suggest-item on' : 'suggest-item'} onClick={() => accept(w)}>
                  <b>{w.slice(0, suggest.plen)}</b>{w.slice(suggest.plen)}
                </div>
              ))}
            </div>
          )}
          <textarea
            ref={inputRef}
            className="code-input"
            spellCheck={false}
            wrap="off"
            value={view.text}
            onChange={(e) => {
              const edit = applyEdit(text, view, e.target.value, e.target.selectionStart)
              if ('unfold' in edit) {
                // 접힌 자리를 건드린 편집은 막고, 대신 그 구간을 펼친다.
                const seg = view.segs.find((g) => g.line === edit.unfold)
                keepSel.current = seg ? [seg.f0, seg.f0] : undefined
                setHidden((prev) => {
                  const next = new Map(prev)
                  next.delete(edit.unfold)
                  return next
                })
                closeSuggest()
                return
              }
              const reveal = edit.reveal
              if (reveal !== undefined) keepSel.current = [edit.from + edit.inserted.length, edit.from + edit.inserted.length]
              setHidden((prev) => {
                const next = shiftHidden(text, prev, edit.from, edit.to, edit.inserted)
                if (reveal === undefined) return next
                // 접힌 자리 바로 앞뒤에 넣은 줄바꿈은 숨겨진 쪽에 새 줄을 만들므로 그 구간을 펼쳐 보이게 한다.
                const opened = new Map(next)
                opened.delete(reveal)
                return opened
              })
              onChange(edit.text)
              if ((e.nativeEvent as InputEvent).inputType === 'insertText') refreshSuggest(e.target)
              else closeSuggest()
            }}
            onSelect={(e) => {
              // 커서가 접힌 자리 안으로 들어오면 펼친다
              const at = e.currentTarget.selectionStart
              const seg = view.segs.find((g) => at > g.d0 && at < g.d1)
              if (seg) setFold(seg.line, false)
            }}
            onBlur={closeSuggest}
            onClick={closeSuggest}
            onKeyDown={(e) => {
              if (onSuggestKey(e)) return
              if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
                e.preventDefault()
                onSave()
              } else if (e.key === 'Tab' && !e.ctrlKey && !e.altKey && !e.metaKey) {
                e.preventDefault()
                document.execCommand('insertText', false, '  ') // 실행 취소(Ctrl+Z)가 유지되도록 입력으로 넣는다
              }
            }}
          />
        </div>
      </div>
    </div>
  )
}
