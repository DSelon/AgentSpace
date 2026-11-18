/** 에이전트가 아닌 곳(사용자, 다른 프로그램)에서 한 변경의 행위자 이름 */
export const EXTERNAL_ACTOR = '외부'

/** 감시기로 감지한 파일 변경을 누가 했는지 추정한다. 도구 훅으로 잡은 변경은 이 함수를 쓰지 않는다. */
export function attributeActor(runningAgentNames: string[]): string {
  if (runningAgentNames.length === 1) return runningAgentNames[0]
  if (runningAgentNames.length > 1) return '알 수 없음'
  return EXTERNAL_ACTOR
}
