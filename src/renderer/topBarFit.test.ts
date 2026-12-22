import { describe, expect, it } from 'vitest'
import { applyFit } from './useFitTopBar'
import { shortUsageLabel } from './components/UsageLabel'

/** 단계에 따라 맞는지 흉내 낸다 */
const run = (fitsAt: (level: number) => boolean): DOMStringMap => {
  const d: DOMStringMap = {}
  applyFit(d, () => fitsAt(Number(d.fit)))
  return d
}

describe('applyFit', () => {
  it('넘치지 않으면 아무것도 숨기지 않는다', () => {
    expect(run(() => true)).toEqual({ fit: '0' })
  })
  it('왼쪽을 고정해 맞으면 아무것도 숨기지 않는다(왼쪽만 넘쳐 게이지가 숨던 문제)', () => {
    const d: DOMStringMap = {}
    let pinned = false
    applyFit(d, () => pinned, () => (pinned = true))
    expect(d).toEqual({ fit: '0', pin: '' })
  })
  it('맞는 첫 단계에서 멈추고, 끝까지 넘치면 마지막 단계(한 구간)', () => {
    expect(run((level) => level >= 2)).toEqual({ fit: '2' })
    expect(run(() => false)).toEqual({ fit: '4' })
  })
})

describe('사용량 구간의 짧은 표기', () => {
  it('긴 모델 묶음 이름은 줄이고 짧은 이름은 그대로 둔다', () => {
    expect(shortUsageLabel('Claude and GPT 주간')).toBe('Claude·GPT 주간')
    expect(shortUsageLabel('GPT-5.3-Codex-Spark 5시간')).toBe('Spark 5시간')
    expect(shortUsageLabel('Sonnet 주간')).toBe('Sonnet 주간')
  })
})
