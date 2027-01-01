import { describe, expect, it } from 'vitest'
import { fakeSession } from './testing/fakeSession'

// claude 2.1.355에 403(oauth_not_allowed_for_organization)을 돌려준 실제 SDK 메시지에서 쓰는 필드만
const TEXT = "Claude Code can't use your Claude subscription, usually because your plan has ended or a payment is past due · Pay or renew at https://claude.ai/settings/billing (if you just paid, try again shortly)"
const assistant = (error = 'oauth_org_not_allowed', text = TEXT) => ({ type: 'assistant', message: { model: '<synthetic>', role: 'assistant', content: [{ type: 'text', text }], usage: { input_tokens: 0, output_tokens: 0 } }, parent_tool_use_id: null, error })
const result = (over: object = {}) => ({ type: 'result', subtype: 'success', is_error: true, result: TEXT, ...over })
const reply = { type: 'assistant', message: { model: 'claude-sonnet-5', content: [{ type: 'text', text: 'hi' }], usage: { input_tokens: 5 } }, parent_tool_use_id: null }
const success = result({ is_error: false, result: 'hi' })

async function run(messages: unknown[], blockedAt?: number) {
  const s = fakeSession()
  s.account.subscriptionBlockedAt = blockedAt
  await s.run(messages).catch(() => undefined) // rate_limit 뒤의 계정 전환은 가짜 계정이 지원하지 않는다(범위 밖)
  return { ...s, lines: s.agent.items.filter((i) => !i.text.startsWith('에이전트 프로세스가')).map((i) => [i.kind, i.text]) }
}
const expired = expect.stringMatching(/^실행 실패: .*Claude 구독을 사용할 수 없습니다.*settings\/billing/)

describe('실행 오류 표시', () => {
  it('구독 사용 불가: 답변 말풍선과 오류(코드) 줄 없이 한 줄만 남기고 계정에 표시한다', async () => {
    const t = await run([assistant(), result()])
    expect(t.lines).toEqual([['system', expired]])
    expect(t.account.subscriptionBlockedAt).toBeDefined()
  })
  it('그 밖의 오류는 CLI 원문 한 줄', async () => {
    const t = await run([assistant('server_error', 'API Error: 500'), result({ result: 'API Error: 500' })])
    expect(t.lines).toEqual([['system', '실행 실패: API Error: 500']])
    expect(t.account.subscriptionBlockedAt).toBeUndefined()
  })
  it('결과가 성공으로 오거나 오지 않아도 오류는 남는다', async () => {
    expect((await run([assistant(), result({ is_error: false })])).lines).toEqual([['system', expired]])
    expect((await run([assistant()])).lines).toEqual([['system', expired]])
  })
  it('rate_limit은 그대로 말풍선으로 보인다', async () => {
    const t = await run([assistant('rate_limit', '한도')])
    expect(t.lines[0]).toEqual(['assistant', '한도'])
    expect(t.lines.some(([, text]) => text.startsWith('실행 실패') || text.startsWith('오류('))).toBe(false)
  })
  it('모델이 응답한 성공한 턴만 구독 사용 불가를 푼다', async () => {
    expect((await run([success], 5)).account.subscriptionBlockedAt).toBe(5)
    expect((await run([reply, success], 5)).account.subscriptionBlockedAt).toBeUndefined()
  })
})
