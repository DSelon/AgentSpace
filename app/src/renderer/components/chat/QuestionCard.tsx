import { useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import type { QuestionRequest } from '../../../shared/types'
import { cardScrollDelta } from '../../chatScroll'
import { Icon } from '../Icons'

/** 질문 도구(AskUserQuestion) 카드. 한 질문씩 넘겨 본다. 선택지는 라디오/체크박스, 마지막 '기타'는 선택하면 입력칸이 열린다 */
export function QuestionCard({ req, onAnswer }: { req: QuestionRequest; onAnswer: (answer: string[][] | null) => void }) {
  const qs = req.questions
  const [step, setStep] = useState(0)
  const [sel, setSel] = useState<number[][]>(() => qs.map(() => []))
  const [other, setOther] = useState<string[]>(() => qs.map(() => ''))
  const root = useRef<HTMLDivElement>(null)
  const multi = qs.length > 1
  const last = step === qs.length - 1
  const q = qs[step]
  const answered = (i: number): boolean => sel[i].length > 0 && (!sel[i].includes(qs[i].options.length) || other[i].trim() !== '')
  const missing = qs.map((_, i) => i).filter((i) => !answered(i))
  const canNext = answered(step) && (!last || missing.length === 0)
  // 질문을 넘겨 카드가 길어져 하단이 채팅 스크롤 영역 밖으로 나가면, 하단이 보일 만큼만 내린다(카드가 더 크면 상단까지만)
  const moved = useRef(false)
  useLayoutEffect(() => {
    if (!moved.current) { moved.current = true; return }
    const card = root.current
    const box = card?.closest<HTMLElement>('.messages')
    if (!card || !box) return
    const c = card.getBoundingClientRect()
    const b = box.getBoundingClientRect()
    const pad = parseFloat(getComputedStyle(box).paddingBottom) || 0
    const d = cardScrollDelta(c, b, pad)
    if (d > 0) box.scrollTop += d
  }, [step])
  const go = (i: number): void => {
    setStep(Math.min(Math.max(i, 0), qs.length - 1))
    // 이동 뒤 키보드로 바로 고를 수 있게 새 질문의 선택지에 포커스(스크롤은 건드리지 않는다)
    setTimeout(() => root.current?.querySelector<HTMLElement>('[tabindex="0"]')?.focus({ preventScroll: true }), 0)
  }
  const next = (): void => {
    if (!canNext) return
    if (!last) { go(step + 1); return }
    onAnswer(qs.map((x, i) => [...sel[i]].sort((a, b) => a - b).map((k) => (k === x.options.length ? other[i].trim() : x.options[k].label))))
  }
  const pick = (k: number): void => {
    setSel((cur) => cur.map((v, i) => {
      if (i !== step) return v
      if (!q.multiSelect) return [k]
      return v.includes(k) ? v.filter((x) => x !== k) : [...v, k]
    }))
    if (k === q.options.length) setTimeout(() => root.current?.querySelector<HTMLInputElement>('input.qother')?.focus({ preventScroll: true }), 0)
  }
  const onKey = (e: KeyboardEvent<HTMLDivElement>, k: number): void => {
    if (e.key === ' ' && !e.ctrlKey) { e.preventDefault(); pick(k); return }
    if (!['ArrowDown', 'ArrowUp', 'ArrowRight', 'ArrowLeft'].includes(e.key)) return
    e.preventDefault()
    const n = q.options.length + 1
    const to = (k + (e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : n - 1)) % n
    const row = e.currentTarget.parentElement?.children[to] as HTMLElement | undefined
    row?.focus({ preventScroll: true })
    if (!q.multiSelect) pick(to)
  }
  const rows = [...q.options.map((o) => ({ label: o.label, desc: o.description })), { label: '기타', desc: '' }]
  const focusable = sel[step][0] ?? 0
  return (
    <div className="qcard-wrap">
      <div className="qcard-badge"><span className="qcard-dot" />입력이 필요합니다</div>
      <div className="qcard" ref={root} onKeyDown={(e) => { if (e.key === 'Enter' && e.ctrlKey) { e.preventDefault(); next() } }}>
        <div className="qhead">
          <span className="qtitle">{q.question}</span>
          {multi && (
            <span className="qnav">
              <button className="qnav-btn" aria-label="이전 질문" disabled={step === 0} onClick={() => go(step - 1)}><Icon name="chevron" size={13} className="flip" /></button>
              <span className={answered(step) ? 'qnav-text' : 'qnav-text open'}>{qs.length}개 중 {step + 1}번째</span>
              <button className="qnav-btn" aria-label="다음 질문" disabled={last} onClick={() => go(step + 1)}><Icon name="chevron" size={13} /></button>
            </span>
          )}
        </div>
        <div key={step} role={q.multiSelect ? 'group' : 'radiogroup'} aria-label={q.question}>
          {rows.map((r, k) => {
            const on = sel[step].includes(k)
            const isOther = k === q.options.length
            return (
              <div key={k} role={q.multiSelect ? 'checkbox' : 'radio'} aria-checked={on} tabIndex={q.multiSelect || k === focusable ? 0 : -1} className={on ? 'qopt on' : 'qopt'} onClick={() => pick(k)} onKeyDown={(e) => onKey(e, k)}>
                <span className={q.multiSelect ? 'qmark box' : 'qmark'}>{q.multiSelect && on && <Icon name="check" size={11} />}</span>
                <span className="qtext">
                  <span className="qlabel">{r.label}</span>
                  {r.desc && <span className="qdesc">{r.desc}</span>}
                  {isOther && on && <input className="qother" value={other[step]} placeholder="직접 입력" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => { if (!(e.key === 'Enter' && e.ctrlKey)) e.stopPropagation() }} onChange={(e) => setOther((cur) => cur.map((v, i) => (i === step ? e.target.value : v)))} />}
                </span>
              </div>
            )
          })}
        </div>
        {last && multi && missing.length > 0 && (
          <div className="qmissing">
            <span>미답변</span>
            {missing.map((i) => <button key={i} className={i === step ? 'qmiss cur' : 'qmiss'} onClick={() => go(i)}>{i + 1}번</button>)}
          </div>
        )}
        <div className="qactions">
          <button className="qskip" onClick={() => onAnswer(null)}>건너뛰기</button>
          <button className="qsubmit" disabled={!canNext} onClick={next}>{last ? '제출' : '다음'}<kbd>Ctrl</kbd><kbd>↵</kbd></button>
        </div>
      </div>
    </div>
  )
}
