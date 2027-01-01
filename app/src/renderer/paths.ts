// 파일 디렉토리·파일 탭이 쓰는 프로젝트 상대 경로('/' 구분) 계산. core/paths는 node:path를 써서 화면 번들에 넣지 않는다.

/** r이 rel 자신이거나 그 아래 경로인지 */
export const underPath = (r: string, rel: string): boolean => r === rel || r.startsWith(rel + '/')

/** from(폴더면 아래 전체)이 to로 바뀌었을 때 r이 가리킬 경로 */
export const movedPath = (r: string, from: string, to: string): string => (underPath(r, from) ? to + r.slice(from.length) : r)

/** 다른 항목의 하위에 있는 항목은 뺀다(상위만 처리하면 하위도 함께 처리되므로) */
export const topLevel = (rels: string[]): string[] => rels.filter((r) => !rels.some((o) => o !== r && underPath(r, o)))
