/** mermaid 모듈 로드·초기화 실패를 사용자에게 보여줄 한 줄 문구로 바꾼다. 앱 실행 중 재빌드로 지연 로드 청크가 사라진 경우는 재시작을 안내한다. */
export function mermaidLoadError(e: unknown): string {
  const message = e instanceof Error ? e.message : String(e)
  const first = message.split('\n')[0]
  if (/dynamically imported module|Importing a module script failed/i.test(message)) return '다이어그램 모듈을 불러오지 못했습니다. 앱을 다시 시작해 주세요.'
  return `다이어그램을 그리지 못했습니다: ${first}`
}
