/** 파일 디렉토리에 선택 표시할 파일: 파일 탭이 보이는 동안만 활성 파일을 표시한다. */
export function treeActiveRel(shown: 'chat' | 'file' | undefined, activeFile: string | undefined): string | undefined {
  return shown === 'file' ? activeFile : undefined
}

/** 폴더·빈 곳을 눌러 선택을 해제했으면(cleared) 열린 파일이어도 선택 표시하지 않는다(열린 탭은 그대로). */
export function visibleActiveRel(activeRel: string | undefined, cleared: boolean): string | undefined {
  return cleared ? undefined : activeRel
}
