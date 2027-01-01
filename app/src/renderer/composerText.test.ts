import { describe, expect, it } from 'vitest'
import { matchCommands, slashQuery, splitSkill } from './composerText'

describe('slash', () => {
  it('슬래시 입력 중일 때만 접두어를 돌려준다', () => {
    expect(slashQuery('/')).toBe('')
    expect(slashQuery('/re')).toBe('re')
    expect(slashQuery('/rename 하하')).toBeUndefined()
    expect(slashQuery('hi /x')).toBeUndefined()
  })
  it('접두어 일치가 먼저, 포함 일치가 뒤', () => {
    const list = [{ name: 'code-review' }, { name: 'review' }, { name: 'rename' }]
    expect(matchCommands(list, 're').map((c) => c.name)).toEqual(['review', 'rename', 'code-review'])
    expect(matchCommands(list, '')).toHaveLength(3)
  })
})

describe('splitSkill', () => {
  it('맨 앞 스킬 문구만 나눈다', () => {
    expect(splitSkill('/work 로그인 고쳐줘')).toEqual({ skill: '/work', rest: ' 로그인 고쳐줘' })
    expect(splitSkill('/work')).toEqual({ skill: '/work', rest: '' })
    expect(splitSkill('/plugin:run-it\n내용')).toEqual({ skill: '/plugin:run-it', rest: '\n내용' })
  })
  it('스킬이 아닌 글은 그대로 둔다', () => {
    expect(splitSkill('안녕 /work')).toEqual({ skill: '', rest: '안녕 /work' })
    expect(splitSkill('/usr/bin/node')).toEqual({ skill: '', rest: '/usr/bin/node' })
    expect(splitSkill('/')).toEqual({ skill: '', rest: '/' })
  })
})
