import { useEffect, useMemo, useState } from 'react'
import { escapeHtml, highlightFile } from '../markdown'

const HIGHLIGHT_DELAY = 150 // 입력이 멈춘 뒤 구문 강조를 다시 계산한다
const HIGHLIGHT_MAX_CHARS = 200_000 // 이보다 크거나 줄이 많으면 강조 없이 글자만 보여 입력이 즉시 반응하게 한다
const HIGHLIGHT_MAX_LINES = 5000

interface Props {
  rel: string
  text: string
  onChange(text: string): void
  onSave(): void
}

/**
 * 코드 편집기: 투명한 textarea 아래에 구문 강조 HTML을 같은 글꼴·간격으로 겹쳐 그린다.
 * 하나의 스크롤 영역 안에서 함께 움직이므로 스크롤·줄 번호가 어긋나지 않는다.
 */
export function CodeView({ rel, text, onChange, onSave }: Props) {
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
  const html = (heavy || settled !== text ? escapeHtml(text) : highlighted) + ' ' // 끝 공백: 마지막 빈 줄 높이 유지
  const numbers = useMemo(() => Array.from({ length: count }, (_, i) => i + 1).join('\n'), [count])

  return (
    <div className="code-edit">
      <div className="code-edit-body">
        <pre className="code-gutter" style={{ minWidth: `${String(count).length}ch` }} aria-hidden>{numbers}</pre>
        <div className="code-stack">
          <pre className="code-hl hljs" aria-hidden dangerouslySetInnerHTML={{ __html: html }} />
          <textarea
            className="code-input"
            spellCheck={false}
            wrap="off"
            value={text}
            onChange={(e) => onChange(e.target.value)}
            onKeyDown={(e) => {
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
