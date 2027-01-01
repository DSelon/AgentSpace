import { describe, expect, it } from 'vitest'
import { runErrorText } from './runError'

describe('runErrorText', () => {
  it('구독 사용 불가는 계정·원인·확인 주소·전환 방법을 알린다', () => {
    const text = runErrorText('oauth_org_not_allowed', "Claude Code can't use your Claude subscription", 'user@example.com')
    expect(text).toContain('user@example.com 계정')
    expect(text).toContain('요금제가 끝났거나 결제가 밀렸을 때')
    expect(text).toContain('https://claude.ai/settings/billing')
    expect(text).toContain('계정 창에서 다른 계정으로 전환')
    expect(text).not.toContain("can't use")
  })
  it('그 밖의 오류는 CLI 원문, 원문이 없으면 코드', () => {
    expect(runErrorText('server_error', 'API Error: 500', 'a')).toBe('API Error: 500')
    expect(runErrorText('unknown', '', 'a')).toBe('unknown')
  })
})
