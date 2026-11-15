import { useEffect, useMemo, useRef, useState } from 'react'
import { splitCodeLines } from '../codeLines'
import { visibleLines } from '../fold'
import { highlightFile } from '../markdown'
import { Icon } from './Icons'

const ROW = 20 // 고정 행 높이(px). 보이는 행만 그린다.
const PAD = 6
const OVERSCAN = 12

/** 접힌 줄 끝에 붙이는 닫는 줄: 들여쓰기만 뺀다(구문 강조 span 안쪽의 공백은 건드리지 않는다) */
const trimIndent = (html: string): string => html.replace(/^((?:<span[^>]*>)*)\s+/, '$1')

/**
 * 코드 편집기 하나로 보기와 편집을 겸한다: 줄 번호, 구문 강조, 괄호 접기/펼치기, 줄무늬. 강조된 행(가상화)은 아래에 그리고,
 * 같은 글꼴·행 높이의 투명한 textarea를 그 위에 겹쳐 입력을 받는다. 접힌 구간이 있으면 줄이 어긋나므로 코드를 누르는 순간 모두 펼친 뒤 편집한다.
 */
export function CodeView({ rel, text, onChange, onSave }: { rel: string; text: string; onChange(v: string): void; onSave(): void }) {
  const { lines, folds, maxLen } = useMemo(() => {
    const r = splitCodeLines(highlightFile(rel, text))
    let max = 0
    for (let p = 0; p < text.length; ) {
      let q = text.indexOf('\n', p)
      if (q < 0) q = text.length
      if (q - p > max) max = q - p
      p = q + 1
    }
    return { ...r, maxLen: max }
  }, [rel, text])
  const [folded, setFolded] = useState<Set<number>>(new Set())
  const [view, setView] = useState({ top: 0, height: 600 })
  const box = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    const el = box.current
    if (!el) return
    const update = (): void => setView({ top: el.scrollTop, height: el.clientHeight })
    update()
    el.addEventListener('scroll', update, { passive: true })
    const ro = new ResizeObserver(update)
    ro.observe(el)
    return () => {
      el.removeEventListener('scroll', update)
      ro.disconnect()
    }
  }, [])

  const toggle = (line: number): void =>
    setFolded((prev) => {
      const next = new Set(prev)
      if (next.has(line)) next.delete(line)
      else next.add(line)
      return next
    })

  const unfoldAndEdit = (): void => {
    if (folded.size === 0) return
    setFolded(new Set())
    setTimeout(() => input.current?.focus(), 0)
  }

  const visible = useMemo(() => visibleLines(lines.length, folds, folded), [lines.length, folds, folded])
  const first = Math.max(0, Math.floor((view.top - PAD) / ROW) - OVERSCAN)
  const last = Math.min(visible.length, Math.ceil((view.top + view.height) / ROW) + OVERSCAN)
  const digits = String(lines.length).length
  const textLines = useMemo(() => text.split('\n').length, [text])

  const rows = []
  for (let n = first; n < last; n++) {
    const line = visible[n]
    const fold = folds.get(line)
    const isFolded = fold !== undefined && folded.has(line)
    rows.push(
      <div key={line} className={n % 2 ? 'code-row alt' : 'code-row'} onMouseDown={(e) => { if (!(e.target as HTMLElement).closest('button')) unfoldAndEdit() }}>
        <span className="code-ln" style={{ minWidth: `${digits}ch` }}>{line + 1}</span>
        <span className="code-fold">
          {fold && (
            <button className={isFolded ? 'fold-btn closed' : 'fold-btn'} title={isFolded ? '펼치기' : '접기'} aria-label={isFolded ? '펼치기' : '접기'} onClick={() => toggle(line)}>
              <Icon name="chevron" size={11} />
            </button>
          )}
        </span>
        <code className="hljs" dangerouslySetInnerHTML={{ __html: lines[line] || ' ' }} />
        {fold && isFolded && (
          <>
            <button className="fold-more" title="펼치기" onClick={() => toggle(line)}>⋯</button>
            <code className="hljs fold-end" dangerouslySetInnerHTML={{ __html: trimIndent(lines[fold.end]) }} />
          </>
        )}
      </div>
    )
  }
  return (
    <div className="code-view" ref={box}>
      <div className="code-sizer" style={{ height: visible.length * ROW + PAD * 2, minWidth: `calc(${maxLen}ch + ${digits}ch + 80px)` }}>
        <div className="code-rows" style={{ top: PAD + first * ROW }}>{rows}</div>
        <textarea
          ref={input}
          className="code-input"
          spellCheck={false}
          wrap="off"
          aria-label="코드"
          value={text}
          disabled={folded.size > 0}
          style={{ top: PAD, left: `calc(${digits}ch + 40px)`, height: textLines * ROW }}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
              e.preventDefault()
              onSave()
            }
          }}
        />
      </div>
    </div>
  )
}
