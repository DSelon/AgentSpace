/** 밖에서 온 값(CLI 출력, 기록 파일 등)의 모양을 확인하는 공용 도우미 */
export type Obj = Record<string, unknown>

/** 객체인지(배열도 객체로 본다) */
export const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null

/** 글자열이면 그대로, 아니면 빈 글 */
export const str = (v: unknown): string => (typeof v === 'string' ? v : '')
