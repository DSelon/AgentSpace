/**
 * 밖에서 값을 밀어 넣는 비동기 입력 스트림. 에이전트 프로세스가 사는 동안 사용자 메시지를 계속 흘려보내는 데 쓴다.
 * end() 이후에는 남은 값을 모두 내보낸 뒤 반복이 끝난다.
 */
export class InputStream<T> implements AsyncIterable<T> {
  private buffer: T[] = []
  private waiting: ((r: IteratorResult<T>) => void) | undefined
  private ended = false

  push(value: T): void {
    if (this.ended) return
    if (this.waiting) {
      const resolve = this.waiting
      this.waiting = undefined
      resolve({ value, done: false })
    } else this.buffer.push(value)
  }

  end(): void {
    this.ended = true
    if (this.waiting) {
      const resolve = this.waiting
      this.waiting = undefined
      resolve({ value: undefined, done: true })
    }
  }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    return {
      next: () => {
        const value = this.buffer.shift()
        if (value !== undefined) return Promise.resolve({ value, done: false })
        if (this.ended) return Promise.resolve({ value: undefined, done: true })
        return new Promise((resolve) => {
          this.waiting = resolve
        })
      }
    }
  }
}
