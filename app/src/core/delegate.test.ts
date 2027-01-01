import { describe, expect, it } from 'vitest'
import { modelMismatch, resolveDelegateModel, type ModelLists } from './delegateModel'
import { delegatedPermission, effectivePermission } from './delegatePermission'

describe('도구로 부른 서브의 권한', () => {
  it('표 전체: 호출자보다 넓어지지 않는다', () => {
    const table: [Parameters<typeof delegatedPermission>[0], string, string, string, string][] = [
      // 호출자, 모드, claude, codex, antigravity
      ['claude', 'auto', 'auto', 'auto', 'auto'],
      ['claude', 'default', 'default', 'default', 'default'],
      ['claude', 'acceptEdits', 'acceptEdits', 'default', 'accept-edits'],
      ['claude', 'plan', 'plan', 'readOnly', 'plan'],
      ['codex', 'auto', 'acceptEdits', 'auto', 'accept-edits'],
      ['codex', 'default', 'default', 'default', 'default'],
      ['codex', 'readOnly', 'default', 'readOnly', 'default'],
      ['antigravity', 'auto', 'auto', 'auto', 'auto'],
      ['antigravity', 'default', 'default', 'default', 'default'],
      ['antigravity', 'accept-edits', 'acceptEdits', 'default', 'accept-edits'],
      ['antigravity', 'plan', 'plan', 'readOnly', 'plan']
    ]
    for (const [caller, mode, claude, codex, antigravity] of table) {
      expect([caller, mode, delegatedPermission(caller, mode, 'claude'), delegatedPermission(caller, mode, 'codex'), delegatedPermission(caller, mode, 'antigravity')]).toEqual([caller, mode, claude, codex, antigravity])
    }
  })
  it('설정값과 적용된 모드 중 좁은 쪽이고, 확인 전에는 수동보다 넓지 않다', () => {
    expect(effectivePermission('claude', 'auto', 'auto')).toBe('auto')
    expect(effectivePermission('claude', 'auto', 'default')).toBe('default')
    expect(effectivePermission('claude', 'plan', 'acceptEdits')).toBe('plan')
    expect(effectivePermission('claude', 'auto', undefined)).toBe('default')
    expect(effectivePermission('codex', 'readOnly', undefined)).toBe('readOnly')
    expect(effectivePermission('antigravity', 'accept-edits', 'plan')).toBe('plan')
    expect(effectivePermission('antigravity', 'auto', 'other')).toBe('plan')
  })
  it('모르는 값은 가장 좁게', () => {
    expect(['claude', 'codex', 'antigravity'].map((c) => delegatedPermission('claude', 'bypass', c as 'claude'))).toEqual(['plan', 'readOnly', 'plan'])
  })
})

const lists: ModelLists = {
  claude: [{ value: 'opus', resolvedModel: 'claude-opus-5-6', displayName: 'Opus', efforts: ['low', 'medium', 'high'] }],
  codex: [{ id: 'gpt-6-luna', name: 'Luna 6', efforts: ['low', 'high'], defaultEffort: 'low', isDefault: true }],
  antigravity: [{ id: 'gemini-helium', name: 'Helium', efforts: ['medium', 'high'], defaultEffort: 'medium' }, { id: 'gemini-pro-orchestrator', name: 'Orchestrator', efforts: [], defaultEffort: '' }]
}

describe('도구로 부른 서브의 모델 확인(대체 금지)', () => {
  it('Claude: 별칭·화면 이름·id, 버전이 다르면 오류', () => {
    for (const name of ['opus', 'Opus', 'Opus 5.6', 'claude-opus-5-6']) expect(resolveDelegateModel('claude', name, undefined, lists).model).toBe('opus')
    expect(resolveDelegateModel('claude', 'Opus 5.6', 'high', lists)).toEqual({ model: 'opus', effort: 'high', version: 'Opus 5.6' })
    expect(() => resolveDelegateModel('claude', 'Opus 5.5', undefined, lists)).toThrow('Opus 5.6')
    expect(() => resolveDelegateModel('claude', 'gpt', undefined, lists)).toThrow('가능한 값')
    expect(() => resolveDelegateModel('claude', 'opus', 'max', lists)).toThrow('지원하지 않습니다')
  })
  it('Codex: id·이름(공백·대소문자 무시), 목록이 없거나 모르는 모델·강도는 오류', () => {
    for (const name of ['gpt-6-luna', 'Luna 6', 'luna6']) expect(resolveDelegateModel('codex', name, undefined, lists)).toEqual({ model: 'gpt-6-luna', effort: 'low' })
    expect(() => resolveDelegateModel('codex', 'Luna', undefined, lists)).toThrow('Luna 6')
    expect(() => resolveDelegateModel('codex', 'Luna 6', 'medium', lists)).toThrow('low, high')
    expect(() => resolveDelegateModel('codex', 'Luna 6', undefined, { ...lists, codex: [] })).toThrow('아직 받지 못했습니다')
  })
  it('agy: 이름·id·강도가 붙은 id, effort와 어긋나면 오류', () => {
    expect(resolveDelegateModel('antigravity', 'Helium', undefined, lists)).toEqual({ model: 'gemini-helium', effort: 'medium' })
    expect(resolveDelegateModel('antigravity', 'gemini-helium-high', undefined, lists)).toEqual({ model: 'gemini-helium', effort: 'high' })
    expect(resolveDelegateModel('antigravity', 'gemini-pro-orchestrator', undefined, lists)).toEqual({ model: 'gemini-pro-orchestrator', effort: '' })
    expect(() => resolveDelegateModel('antigravity', 'gemini-helium-high', 'medium', lists)).toThrow('다릅니다')
    expect(() => resolveDelegateModel('antigravity', 'Argon', undefined, lists)).toThrow('Helium')
  })
  it('세션을 연 뒤 실제 값이 다르면 오류', () => {
    expect(modelMismatch('claude', { model: 'opus', effort: 'medium', version: 'Opus 5.6' }, { model: 'claude-opus-5-6[1m]' })).toBeUndefined()
    expect(modelMismatch('claude', { model: 'opus', effort: 'medium', version: 'Opus 5.6' }, { model: 'claude-opus-5-5' })).toContain('Opus 5.5')
    expect(modelMismatch('claude', { model: 'opus', effort: 'medium' }, { model: 'claude-sonnet-5-6' })).toContain('Sonnet 5.6')
    expect(modelMismatch('codex', { model: 'gpt-6-luna', effort: 'low' }, { model: 'gpt-6' })).toContain('gpt-6')
    expect(modelMismatch('codex', { model: 'gpt-6-luna', effort: 'low' }, {})).toContain('알 수 없음')
    expect(modelMismatch('claude', { model: 'opus', effort: 'medium' }, {})).toContain('알 수 없음')
    expect(modelMismatch('antigravity', { model: 'gemini-helium', effort: 'high' }, { model: 'gemini-helium', effort: 'medium' })).toContain('medium')
    expect(modelMismatch('antigravity', { model: 'gemini-helium', effort: 'high' }, { model: 'gemini-helium', effort: 'high' })).toBeUndefined()
  })
})
