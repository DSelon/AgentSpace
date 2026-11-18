/** 첫 열을 한 줄로 둘 표의 첫 열 최대 글자 수. 참조(worker.md) 첫 열은 최대 9자 */
export const KEY_COLUMN_MAX = 16

/** 첫 열 셀(머리글 포함)이 모두 짧으면 true: 그 표만 첫 열을 줄바꿈하지 않는다 */
export function isKeyColumn(firstCells: string[]): boolean {
  return firstCells.every((s) => [...s.trim()].length <= KEY_COLUMN_MAX)
}
