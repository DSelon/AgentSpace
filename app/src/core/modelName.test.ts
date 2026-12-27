import { describe, expect, it } from 'vitest'
import { claudeChoiceName, claudeModelName, codexModelName } from './modelName'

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

describe('codexModelName', () => {
  it("id와 표시 이름을 '이름 버전'으로, 이름이 없으면 'GPT 버전'", () => {
    expect(codexModelName('gpt-6-luna')).toBe('Luna 6')
    expect(codexModelName('GPT-6-Luna')).toBe('Luna 6')
    expect(codexModelName('GPT-6.1 Terra')).toBe('Terra 6.1')
    expect(codexModelName('gpt-5.5')).toBe('GPT 5.5')
    expect(codexModelName('GPT-5.3-Codex-Spark')).toBe('Codex Spark 5.3')
    expect(codexModelName('gpt-5.1-codex-max')).toBe('Codex Max 5.1')
  })
  it('알아볼 수 없으면 undefined(원문을 그대로 보인다)', () => {
    for (const id of [undefined, '', 'o3', 'gpt-oss-120b', 'gpt-4o', 'codex-mini-latest', 'Daybreak Blue', 'claude-opus-5-5']) expect(codexModelName(id)).toBeUndefined()
  })
})
