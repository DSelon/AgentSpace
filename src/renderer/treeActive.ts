/** 파일 디렉토리에 선택 표시할 파일: 파일 탭이 보이는 동안만 활성 파일을 표시한다. */
export function treeActiveRel(shown: 'chat' | 'file' | undefined, activeFile: string | undefined): string | undefined {
  return shown === 'file' ? activeFile : undefined
}
