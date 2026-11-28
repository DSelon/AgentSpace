import { describe, expect, it } from 'vitest'
import { claudeChoiceName, claudeModelName } from './modelName'

describe('claudeModelName', () => {
  it('모델 id에서 패밀리와 버전을 읽는다', () => {
    expect(claudeModelName('claude-opus-5-5')).toBe('Opus 5.5')
    expect(claudeModelName('claude-opus-5-5-20260101')).toBe('Opus 5.5')
    expect(claudeModelName('claude-opus-4-1-20250805')).toBe('Opus 4.1')
    expect(claudeModelName('claude-sonnet-4-20250514')).toBe('Sonnet 4')
    expect(claudeModelName('claude-sonnet-5')).toBe('Sonnet 5')
    expect(claudeModelName('claude-3-5-haiku-20241022')).toBe('Haiku 3.5')
    expect(claudeModelName('claude-fable-5-2')).toBe('Fable 5.2')
    expect(claudeModelName('claude-opus-5-5[1m]')).toBe('Opus 5.5')
  })
  it('알아볼 수 없으면 undefined', () => {
    expect(claudeModelName(undefined)).toBeUndefined()
    expect(claudeModelName('')).toBeUndefined()
    expect(claudeModelName('gpt-5.2')).toBeUndefined()
    expect(claudeModelName('opus')).toBeUndefined()
  })
})

describe('claudeChoiceName', () => {
  const models = [{ value: 'opus', resolvedModel: 'claude-opus-5-5', displayName: 'Opus' }, { value: 'sonnet', displayName: 'Sonnet' }]
  it('별칭의 실제 모델 id에서 버전까지 표시한다', () => {
    expect(claudeChoiceName('opus', models)).toBe('Opus 5.5')
  })
  it('목록을 아직 못 받았으면 최근 실행에서 확인한 모델 id를, 그것도 없으면 별칭만', () => {
    expect(claudeChoiceName('opus', [], 'claude-opus-5-5-20260101')).toBe('Opus 5.5')
    expect(claudeChoiceName('sonnet', [], 'claude-opus-5-5')).toBe('Sonnet') // 다른 모델을 쓴 기록은 쓰지 않는다
    expect(claudeChoiceName('sonnet', models)).toBe('Sonnet')
  })
});
