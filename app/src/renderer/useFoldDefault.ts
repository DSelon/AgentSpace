import { useCallback, useState } from 'react'

const FOLD_KEY = 'agentspace.foldDefault'

/** 코드 파일을 새로 열 때 괄호 구간을 접어 둘지. 모든 파일 탭이 같은 값을 보고, 다음 실행에도 유지한다 */
export function useFoldDefault(): [boolean, () => void] {
  const [foldDefault, setFoldDefault] = useState(() => {
    try {
      return localStorage.getItem(FOLD_KEY) === '1'
    } catch {
      return false
    }
  })
  const toggleFold = useCallback((): void => {
    setFoldDefault((prev) => {
      try {
        localStorage.setItem(FOLD_KEY, prev ? '0' : '1')
      } catch {
        /* 저장 실패는 무시: 이번 실행에서만 적용 */
      }
      return !prev
    })
  }, [])
  return [foldDefault, toggleFold]
}
