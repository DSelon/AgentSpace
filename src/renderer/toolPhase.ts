/** 도구 이름을 상태 줄에 보일 짧은 문구로 바꾼다. 명령·경로 원문은 쓰지 않는다 */
export function toolPhase(tool?: string): string {
  switch (tool) {
    case 'Read':
      return '파일 읽는 중'
    case 'Glob':
    case 'Grep':
      return '파일 검색 중'
    case 'Bash':
      return '명령 실행 중'
    case 'Edit':
    case 'Write':
      return '파일 수정 중'
    default:
      return '작업 중'
  }
}

/** 컨텍스트 칩 툴팁. 토큰은 최대값을 알 때만 덧붙인다 */
export function ctxTip(percent: number, max?: number): string {
  const lines = ['대화가 모델이 한 번에 기억할 수 있는 양 중 ' + percent + '%를 쓰고 있어요. 가득 차면 오래된 내용이 요약·정리돼요.']
  if (max !== undefined && max > 0) lines.push(`사용 ${Math.round((percent * max) / 100).toLocaleString('en-US')} / 최대 ${max.toLocaleString('en-US')} 토큰`)
  lines.push('80% 이상: 곧 가득 차요(주의) · 90% 이상: 거의 가득 찼어요(위험)')
  return lines.join('\n')
}
