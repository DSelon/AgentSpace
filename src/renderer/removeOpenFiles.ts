const underPath = (r: string, rel: string): boolean => r === rel || r.startsWith(rel + '/')

/** rel(폴더면 아래 전체)이 지워졌을 때 남는 열린 파일 목록과, 활성 파일이 지워졌으면 대신 활성화할 파일 */
export function removeOpenFiles(files: string[], active: string | undefined, rel: string): { rest: string[]; active: string | undefined } {
  const rest = files.filter((r) => !underPath(r, rel))
  if (!active || !underPath(active, rel)) return { rest, active }
  return { rest, active: rest[Math.min(Math.max(files.indexOf(active), 0), rest.length - 1)] }
}
