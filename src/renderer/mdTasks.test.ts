import { describe, expect, it } from 'vitest'
import { countTasks, toggleTask } from './mdTasks'

describe('md 체크박스 토글', () => {
  it('n번째 체크박스의 [ ] <-> [x]만 바꾼다', () => {
    const src = '# t\n\n- [ ] 가\n- [x] 나\n* [X] 다\n1. [ ] 라\n'
    expect(toggleTask(src, 0)).toBe('# t\n\n- [x] 가\n- [x] 나\n* [X] 다\n1. [ ] 라\n')
    expect(toggleTask(src, 1)).toBe('# t\n\n- [ ] 가\n- [ ] 나\n* [X] 다\n1. [ ] 라\n')
    expect(toggleTask(src, 2)).toBe('# t\n\n- [ ] 가\n- [x] 나\n* [ ] 다\n1. [ ] 라\n')
    expect(toggleTask(src, 3)).toBe('# t\n\n- [ ] 가\n- [x] 나\n* [X] 다\n1. [x] 라\n')
    expect(toggleTask(src, 4)).toBeUndefined()
  })
  it('코드 블록 안 체크박스는 세지 않는다', () => {
    const src = '- [ ] a\n```\n- [ ] code\n```\n~~~md\n- [x] tilde\n~~~\n- [ ] b\n'
    expect(countTasks(src)).toBe(2)
    expect(toggleTask(src, 1)).toBe('- [ ] a\n```\n- [ ] code\n```\n~~~md\n- [x] tilde\n~~~\n- [x] b\n')
  })
  it('frontmatter 안은 세지 않고, 본문 줄 위치는 어긋나지 않는다', () => {
    const src = '---\ntitle: x\ntags:\n  - [ ] y\n---\n- [ ] 본문\n'
    expect(countTasks(src)).toBe(1)
    expect(toggleTask(src, 0)).toBe('---\ntitle: x\ntags:\n  - [ ] y\n---\n- [x] 본문\n')
  })
  it('중첩·인용 안 체크박스와 CRLF 줄바꿈을 지킨다', () => {
    const src = '- [ ] a\r\n  - [x] b\r\n> - [ ] c\r\n'
    expect(countTasks(src)).toBe(3)
    expect(toggleTask(src, 1)).toBe('- [ ] a\r\n  - [ ] b\r\n> - [ ] c\r\n')
    expect(toggleTask(src, 2)).toBe('- [ ] a\r\n  - [x] b\r\n> - [x] c\r\n')
  })
  it('체크박스가 아닌 글은 건드리지 않는다', () => {
    expect(countTasks('- [ ]\n- [] x\n[ ] y\n- [a] z\n본문 - [ ] w\n')).toBe(0)
  })
})
