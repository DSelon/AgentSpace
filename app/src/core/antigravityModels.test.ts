import { describe, expect, it } from 'vitest'
import { agySelection, groupAgyModels } from './antigravityModels'

describe('groupAgyModels', () => {
  it("버전이 앞에 오는 이름은 다른 AI처럼 '이름 버전'으로 바꾼다", () => {
    const rows = [{ id: 'a', name: 'Gemini 3.1 Pro' }, { id: 'b', name: 'Gemini 3.1 Flash Lite' }, { id: 'c', name: 'Claude Sonnet 4.6' }, { id: 'd', name: 'GPT-OSS 120B' }, { id: 'e', name: 'Gemini 3.1 Pro (Thinking)' }]
    expect(groupAgyModels(rows).map((m) => m.name)).toEqual(['Pro 3.1', 'Flash Lite 3.1', 'Sonnet 4.6', 'GPT-OSS 120B', 'Pro 3.1 (Thinking)'])
  })
  it('표시 이름 앞의 Gemini ·Claude 접두어를 떼고, id와 공백 없는 이름은 유지한다', () => {
    const out = groupAgyModels([
      { id: 'gemini-helium-high', name: 'Gemini Helium (High)' },
      { id: 'gemini-helium-low', name: 'Gemini Helium (Low)' },
      { id: 'claude-opus-5-5-thinking', name: 'Claude Opus 5.5 (Thinking)' },
      { id: 'gemini-pro-orchestrator', name: 'gemini-pro-orchestrator' },
      { id: 'gemini-only', name: 'Gemini ' }
    ])
    expect(out).toEqual([
      { id: 'gemini-helium', name: 'Helium', efforts: ['low', 'high'], defaultEffort: 'high' },
      { id: 'claude-opus-5-5-thinking', name: 'Opus 5.5 (Thinking)', efforts: [], defaultEffort: '' },
      { id: 'gemini-pro-orchestrator', name: 'gemini-pro-orchestrator', efforts: [], defaultEffort: '' },
      { id: 'gemini-only', name: 'Gemini ', efforts: [], defaultEffort: '' }
    ])
  })
})

describe('agySelection', () => {
  const models = [
    { id: 'gemini-helium', name: 'Helium', efforts: ['low', 'high'], defaultEffort: 'high' },
    { id: 'claude-opus-5-5-thinking', name: 'Opus 5.5 (Thinking)', efforts: [], defaultEffort: '' }
  ]

  it('고른 값도 실행한 값도 없으면 목록의 첫 모델과 기본 강도를 돌려준다', () => {
    expect(agySelection({}, models)).toEqual({ model: 'gemini-helium', effort: 'high' })
    expect(agySelection({ effortSetting: 'low' }, models)).toEqual({ model: 'gemini-helium', effort: 'low' })
  })

  it('목록이 비어 있으면 빈 값을 돌려준다', () => {
    expect(agySelection({}, [])).toEqual({ model: '', effort: '' })
  })

  it('강도가 없는 모델은 강도가 빈 문자열이다', () => {
    expect(agySelection({ modelSetting: 'claude-opus-5-5-thinking', effortSetting: 'high' }, models)).toEqual({
      model: 'claude-opus-5-5-thinking',
      effort: ''
    })
  })
})
