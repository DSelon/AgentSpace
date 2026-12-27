/** Agent 호출의 지시를 보낸 쪽 이름. 상위가 서브에이전트면 목록과 같은 규칙(type 우선, 없으면 설명), 아니면 에이전트 이름. */
export function promptSender(parent: { type?: string; description?: string } | undefined, agentName: string): string {
  return parent ? parent.type || parent.description || agentName : agentName
}
