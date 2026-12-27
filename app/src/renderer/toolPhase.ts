/** 컨텍스트 칩 툴팁. 토큰은 최대값을 알 때만 덧붙인다 */
export function ctxTip(percent: number, max?: number): string {
  const lines = ['대화가 모델이 한 번에 기억할 수 있는 양 중 ' + percent + '%를 쓰고 있어요. 가득 차면 오래된 내용이 요약·정리돼요.']
  if (max !== undefined && max > 0) lines.push(`사용 ${Math.round((percent * max) / 100).toLocaleString('en-US')} / 최대 ${max.toLocaleString('en-US')} 토큰`)
  lines.push('80% 이상: 곧 가득 차요(주의) · 90% 이상: 거의 가득 찼어요(위험)')
  return lines.join('\n')
}
