import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { encodeCwd, fileLinkCandidates, isHeavyRel, isIgnoredRel, isInside, matchesProjectDirName, resolveInside, validateEntryName, copyName, toProjectRel, resolveImageRel } from './paths'

const root = path.resolve('proj-root')

describe('resolveInside', () => {
  it('프로젝트 안쪽 상대 경로는 절대 경로로 변환', () => {
    expect(resolveInside(root, 'src/a.ts')).toBe(path.join(root, 'src', 'a.ts'))
  })
  it('.. 로 밖으로 나가면 거부', () => {
    expect(() => resolveInside(root, '../x')).toThrow()
    expect(() => resolveInside(root, 'a/../../x')).toThrow()
  })
  it('절대 경로와 NUL 문자는 거부', () => {
    expect(() => resolveInside(root, path.resolve('other'))).toThrow()
    expect(() => resolveInside(root, 'a\0b')).toThrow()
  })
  it('이름이 ..로 시작하는 정상 파일은 허용', () => {
    expect(resolveInside(root, '..foo')).toBe(path.join(root, '..foo'))
  })
})

describe('isInside / toProjectRel', () => {
  it('루트 자신은 안쪽, 형제 폴더는 바깥', () => {
    expect(isInside(root, root)).toBe(true)
    expect(isInside(root, root + '-other')).toBe(false)
  })
  it('도구가 준 절대/상대 경로를 상대 경로로 정규화', () => {
    expect(toProjectRel(root, path.join(root, 'src', 'a.ts'))).toBe('src/a.ts')
    expect(toProjectRel(root, 'src/a.ts')).toBe('src/a.ts')
  })
  it('프로젝트 밖이나 루트 자신은 undefined', () => {
    expect(toProjectRel(root, path.resolve('elsewhere', 'a.ts'))).toBeUndefined()
    expect(toProjectRel(root, root)).toBeUndefined()
  })
})

describe('encodeCwd / matchesProjectDirName', () => {
  it('영숫자 외 문자를 -로 바꾼다', () => {
    expect(encodeCwd('C:\\Files\\my proj')).toBe('C--Files-my-proj')
    expect(encodeCwd('/Users/me/proj')).toBe('-Users-me-proj')
  })
  it('짧은 경로는 정확히 일치해야 함', () => {
    expect(matchesProjectDirName('-Users-me-proj', '/Users/me/proj')).toBe(true)
    expect(matchesProjectDirName('-Users-me-proj2', '/Users/me/proj')).toBe(false)
  })
  it('200자 초과는 앞 200자 일치로 판정', () => {
    const cwd = '/' + 'a'.repeat(250)
    const prefix = encodeCwd(cwd).slice(0, 200)
    expect(matchesProjectDirName(prefix + '-abc123', cwd)).toBe(true)
    expect(matchesProjectDirName('x' + prefix.slice(1) + '-abc123', cwd)).toBe(false)
  })
})

describe('isIgnoredRel', () => {
  it('node_modules, .git 등 하위는 제외', () => {
    expect(isIgnoredRel('node_modules/x/y.js')).toBe(true)
    expect(isIgnoredRel('a/.git/config')).toBe(true)
    expect(isIgnoredRel('src/a.ts')).toBe(false)
  })
})

describe('isHeavyRel', () => {
  it('node_modules·.git 자신과 그 안만 해당하고 out·dist 등은 아니다', () => {
    expect(isHeavyRel('node_modules')).toBe(true)
    expect(isHeavyRel('a/.git/config')).toBe(true)
    expect(isHeavyRel('dist/a.js')).toBe(false)
  })
})

describe('resolveImageRel', () => {
  it('md 파일 기준 상대 경로, 루트 기준 / 경로, 인코딩/쿼리 처리', () => {
    expect(resolveImageRel('docs/a.md', 'img/x.png')).toBe('docs/img/x.png')
    expect(resolveImageRel('docs/a.md', '../x.png')).toBe('x.png')
    expect(resolveImageRel('docs/a.md', '/assets/x.png')).toBe('assets/x.png')
    expect(resolveImageRel('README.md', './my%20pic.png?raw=1#a')).toBe('my pic.png')
    expect(resolveImageRel('docs\\a.md', 'x.png')).toBe('docs/x.png')
  })
  it('외부 URL과 data/file 스킴은 거부', () => {
    expect(resolveImageRel('a.md', 'https://e.com/x.png')).toBeUndefined()
    expect(resolveImageRel('a.md', '//e.com/x.png')).toBeUndefined()
    expect(resolveImageRel('a.md', 'data:image/png;base64,AAAA')).toBeUndefined()
    expect(resolveImageRel('a.md', 'file:///C:/x.png')).toBeUndefined()
    expect(resolveImageRel('a.md', '')).toBeUndefined()
  })
})

describe('fileLinkCandidates', () => {
  it('md 파일 폴더 기준 → 프로젝트 루트 기준 순서, 같으면 하나', () => {
    expect(fileLinkCandidates('docs/a.md', 'src/x.ts')).toEqual(['docs/src/x.ts', 'src/x.ts'])
    expect(fileLinkCandidates('README.md', 'src/x.ts')).toEqual(['src/x.ts'])
    expect(fileLinkCandidates('docs/a.md', '/src/x.ts')).toEqual(['src/x.ts'])
  })
  it('백슬래시, #·? 접미사, 프로젝트 안에서 끝나는 ..', () => {
    expect(fileLinkCandidates('docs/a.md', 'src\\x.ts')).toEqual(['docs/src/x.ts', 'src/x.ts'])
    expect(fileLinkCandidates('docs/a.md', '../b.md#sec')).toEqual(['b.md'])
    expect(fileLinkCandidates('docs/a.md', 'b.md?x=1')).toEqual(['docs/b.md', 'b.md'])
  })
  it('프로젝트 밖(.. 탈출), 드라이브 절대 경로, 스킴, // 는 후보 없음', () => {
    expect(fileLinkCandidates('docs/a.md', '../../x.md')).toEqual([])
    expect(fileLinkCandidates('a.md', 'C:/Windows/win.ini')).toEqual([])
    expect(fileLinkCandidates('a.md', 'C:\\Windows\\win.ini')).toEqual([])
    expect(fileLinkCandidates('a.md', 'https://e.com/x.md')).toEqual([])
    expect(fileLinkCandidates('a.md', '//server/share/x.md')).toEqual([])
    expect(fileLinkCandidates('a.md', '#top')).toEqual([])
  })
})

describe('validateEntryName', () => {
  it('보통 이름은 통과', () => {
    expect(validateEntryName('a.txt')).toBeUndefined()
    expect(validateEntryName('새 폴더')).toBeUndefined()
  })
  it('빈 이름, ., .., 경로 구분자·예약 문자, 끝의 점/공백은 거부', () => {
    for (const bad of ['', '  ', '.', '..', 'a/b', 'a\\b','a:b', 'a*', 'a?', 'a"', 'a<', 'a>', 'a|', 'a\0', 'a.', 'a ']) {
      expect(validateEntryName(bad), JSON.stringify(bad)).toBeTypeOf('string')
    }
  })
})

describe('copyName', () => {
  it('확장자 앞에 복사 접미를 붙이고 겹치면 번호를 올린다', () => {
    expect(copyName('a.txt', false, () => false)).toBe('a 복사.txt')
    expect(copyName('a.txt', false, (c) => c === 'a 복사.txt')).toBe('a 복사 2.txt')
    expect(copyName('a.txt', false, (c) => c === 'a 복사.txt' || c === 'a 복사 2.txt')).toBe('a 복사 3.txt')
  })
  it('폴더는 점이 있어도 확장자로 보지 않는다', () => {
    expect(copyName('v1.2', true, () => false)).toBe('v1.2 복사')
  })
})
