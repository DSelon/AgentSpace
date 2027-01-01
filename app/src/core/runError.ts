/** (Claude) 구독을 쓸 수 없을 때(요금제 종료·결제 지연) SDK assistant 메시지의 error 코드 */
export const SUBSCRIPTION_ERROR = 'oauth_org_not_allowed'

/** 실행 실패 사유로 보일 글. 구독 사용 불가는 어느 계정의 무슨 일인지 풀어 쓰고, 그 밖은 CLI 원문을 그대로 둔다 */
export function runErrorText(code: string, cliText: string, account: string): string {
  if (code !== SUBSCRIPTION_ERROR) return cliText || code
  return `${account} 계정의 Claude 구독을 사용할 수 없습니다. 요금제가 끝났거나 결제가 밀렸을 때 나는 오류입니다(조직 계정이면 좌석이 없을 때도 해당). https://claude.ai/settings/billing 에서 확인하세요. 계정 창에서 다른 계정으로 전환할 수 있습니다.`
}
