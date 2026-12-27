import { useEffect, useState } from 'react'
import { SPINNER_VERBS } from '../../spinnerVerbs'
import { Icon } from '../Icons'

const VERB_MS = 4000
const randomVerb = (): string => SPINNER_VERBS[Math.floor(Math.random() * SPINNER_VERBS.length)]
const fmtElapsed = (sec: number): string => (sec < 60 ? `${sec}s` : `${Math.floor(sec / 60)}m ${sec % 60}s`)
const fmtTokens = (n: number): string => (n < 1000 ? String(n) : `${(n / 1000).toFixed(1)}k`)

/** 실행 중 표시: Claude CLI식 스피너 동사(무작위, 수 초마다 교체)와 경과 시간·출력 토큰. 실행 중에만 마운트한다 */
export function Spinner({ tokens }: { tokens: number }) {
  const [verb, setVerb] = useState(randomVerb)
  const [sec, setSec] = useState(0)
  useEffect(() => {
    const t0 = Date.now()
    const tick = setInterval(() => setSec(Math.floor((Date.now() - t0) / 1000)), 1000)
    const swap = setInterval(() => setVerb(randomVerb), VERB_MS)
    return () => {
      clearInterval(tick)
      clearInterval(swap)
    }
  }, [])
  return (
    <div className="spinner">
      <Icon name="sparkle" size={13} className="spinner-ico" />
      <span className="spinner-verb">{verb}…</span>
      <span className="spinner-meta">({fmtElapsed(sec)}{tokens > 0 ? ` · ↓ ${fmtTokens(tokens)} tokens` : ''})</span>
    </div>
  )
}
