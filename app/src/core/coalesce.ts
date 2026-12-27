/** 짧은 시간 안의 중복 호출을 모아 마지막에 한 번만 실행한다. 호출 시점이 아니라 실행 시점의 상태를 쓰게 된다. */
export function coalesce(fn: () => void, ms: number): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  return () => {
    if (timer) return
    timer = setTimeout(() => {
      timer = undefined
      fn()
    }, ms)
  }
}
