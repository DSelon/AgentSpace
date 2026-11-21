/** 에이전트가 아닌 곳(사용자, 다른 프로그램)에서 한 변경의 행위자 이름 */
export const EXTERNAL_ACTOR = '외부'
export const UNKNOWN_ACTOR = '알 수 없음'
const USER_ACTOR = '사용자'

/** 행위자 이름이 실제 에이전트인지(외부·사용자·추정 불가가 아닌지) */
export function isAgentActor(actor: string): boolean {
  return actor !== EXTERNAL_ACTOR && actor !== UNKNOWN_ACTOR && actor !== USER_ACTOR
}

/**
 * 감시기로 감지한 파일 변경을 누가 했는지 추정한다. 도구 훅으로 잡은 변경은 이 함수를 쓰지 않는다.
 * running: 지금 실행 중인 에이전트, recent: 방금 도구를 호출한 에이전트(Bash 등 훅이 대상 파일을 모르는 도구의 변경은
 * 감시기에 늦게 잡히고, 그 사이 실행이 끝났을 수 있다). 둘의 합집합이 1명이면 그 에이전트, 여럿이면 '알 수 없음'.
 */
export function attributeActor(runningAgentNames: string[], recentAgentNames: string[] = []): string {
  const names = [...new Set([...runningAgentNames, ...recentAgentNames])]
  if (names.length === 1) return names[0]
  if (names.length > 1) return UNKNOWN_ACTOR
  return EXTERNAL_ACTOR
}
