import { describe, expect, it } from 'vitest'
import { attributeActor, sameAgent } from './actor'
import { extractBashFolderTargets, extractToolFilePath, extractToolTarget, isFileWriteTool } from './fileTools'

describe('fileTools', () => {
  it('쓰기 도구만 인식', () => {
    expect(isFileWriteTool('Write')).toBe(true)
    expect(isFileWriteTool('Read')).toBe(false)
    expect(isFileWriteTool('toString')).toBe(false)
  })
  it('도구별 경로 필드 추출', () => {
    expect(extractToolFilePath('Edit', { file_path: 'a.ts' })).toBe('a.ts')
    expect(extractToolFilePath('NotebookEdit', { notebook_path: 'n.ipynb' })).toBe('n.ipynb')
    expect(extractToolFilePath('Write', {})).toBeUndefined()
    expect(extractToolFilePath('Write', null)).toBeUndefined()
    expect(extractToolFilePath('Bash', { command: 'rm x' })).toBeUndefined()
  })
})

describe('extractToolTarget', () => {
  it('쓰기 도구는 write', () => {
    expect(extractToolTarget('Write', { file_path: 'a.ts' })).toEqual({ path: 'a.ts', access: 'write', mustBeFile: false })
  })
  it('Read는 file_path, Grep/Glob는 path(파일일 때만 표시하도록 mustBeFile)', () => {
    expect(extractToolTarget('Read', { file_path: 'a.ts' })).toEqual({ path: 'a.ts', access: 'read', mustBeFile: false })
    expect(extractToolTarget('Grep', { pattern: 'x', path: 'src/a.ts' })).toEqual({ path: 'src/a.ts', access: 'read', mustBeFile: true })
    expect(extractToolTarget('Glob', { pattern: '*.ts', path: 'src' })).toEqual({ path: 'src', access: 'read', mustBeFile: true })
  })
  it('경로가 없거나 다른 도구면 undefined', () => {
    expect(extractToolTarget('Grep', { pattern: 'x' })).toBeUndefined()
    expect(extractToolTarget('Read', null)).toBeUndefined()
    expect(extractToolTarget('Bash', { command: 'cat a' })).toBeUndefined()
    expect(extractToolTarget('toString', { path: 'a' })).toBeUndefined()
  })
})

describe('attributeActor', () => {
  const A = { agentName: 'A' }
  const B = { agentName: 'B' }
  it('실행 중 에이전트 수에 따라 추정', () => {
    expect(attributeActor([A])).toEqual(A)
    expect(attributeActor([A, B])).toEqual({ agentName: '알 수 없음' })
    expect(attributeActor([])).toEqual({ agentName: '외부' })
  })

  it('실행이 끝났어도 방금 도구를 호출한 에이전트는 외부가 아니다', () => {
    expect(attributeActor([], [A])).toEqual(A)
    expect(attributeActor([A], [A])).toEqual(A)
    expect(attributeActor([], [A, B])).toEqual({ agentName: '알 수 없음' })
  })

  it('에이전트가 서브에이전트를 기다리는 중이면 서브에이전트가 한 일로 본다', () => {
    const E = { agentName: 'A', sub: 'Explore' }
    expect(attributeActor([A], [E])).toEqual(E)
    expect(attributeActor([A], [], [E])).toEqual(E)
    expect(attributeActor([], [E])).toEqual(E)
  })

  it('서브가 후보에 있으면 상위 에이전트로 귀속하지 않는다: 가장 최근에 쓴 서브, 없으면 가장 늦게 시작한(깊은) 서브', () => {
    const D1 = { agentName: 'A', sub: 'Explore' }
    const D2 = { agentName: 'A', sub: 'Plan' }
    expect(attributeActor([A], [], [D1, D2])).toEqual(D2)
    expect(attributeActor([A], [D1, D2], [D1, D2])).toEqual(D2)
    expect(attributeActor([A], [D2, D1], [D1, D2])).toEqual(D1)
    expect(attributeActor([A], [A, D2], [D1, D2])).toEqual(D2)
    expect(attributeActor([A], [A, D1], [D1])).toEqual(D1)
    expect(attributeActor([], [D1, D2])).toEqual(D2)
  })

  it('중첩 서브(서브가 다른 서브를 기다리는 중)의 변경은 서브가 한 일이지 상위 에이전트가 아니다', () => {
    const D1 = { agentName: 'A', sub: 'worker' }
    const D2 = { agentName: 'A', sub: 'Explore' }
    expect(attributeActor([A], [D1], [D1])).toEqual(D1)
    expect(attributeActor([A], [D2], [D1, D2])).toEqual(D2)
    // D1이 도구를 쓴 직후 D2를 띄우고 D2가 Bash로 바꿈(D2는 아직 호출 기록 없음): 상위 에이전트가 아니다
    expect(attributeActor([A], [D1], [D1, D2]).sub).toBeDefined()
  })

  it('이름이 같아도 id가 다르면 다른 에이전트이고, 결과에는 id가 남는다', () => {
    const first = { agentName: 'A', agentId: '1' }
    const second = { agentName: 'A', agentId: '2' }
    expect(attributeActor([first], [])).toEqual(first)
    expect(attributeActor([first, second])).toEqual({ agentName: '알 수 없음' })
    expect(attributeActor([first, second], [second])).toEqual({ agentName: '알 수 없음' })
    expect(attributeActor([first], [first, { ...second, sub: 'Explore' }])).toEqual({ agentName: '알 수 없음' })
    // 서브를 기다리는 에이전트를 후보에서 빼는 것도 그 id에만 해당한다
    expect(attributeActor([first], [], [{ ...first, sub: 'Explore' }])).toEqual({ ...first, sub: 'Explore' })
  })

  it('서로 다른 에이전트가 후보에 섞이면 모호하므로 알 수 없음', () => {
    const E = { agentName: 'A', sub: 'Explore' }
    expect(attributeActor([A, B], [], [E])).toEqual({ agentName: '알 수 없음' })
    expect(attributeActor([], [E, B])).toEqual({ agentName: '알 수 없음' })
  })
})

describe('extractBashFolderTargets', () => {
  it('mkdir/rmdir/rm/mv/cp의 경로 인자만 뽑고 플래그·변수·글롭은 버린다', () => {
    expect(extractBashFolderTargets('mkdir -p out/a && rm -rf "old dir" ; mv a b | cat $X *.ts')).toEqual([
      { path: 'out/a', mayNotExist: true },
      { path: 'old dir', mayNotExist: false },
      { path: 'a', mayNotExist: false },
      { path: 'b', mayNotExist: false }
    ])
  })
  it('다른 명령이거나 문자열이 아니면 비어 있다', () => {
    expect(extractBashFolderTargets('ls -la')).toEqual([])
    expect(extractBashFolderTargets(undefined)).toEqual([])
  })
})

describe('에이전트가 아닌 이름과 id가 섞인 비교', () => {
  it('id 없는 사용자·외부·알 수 없음은 같은 이름의 에이전트와 같지 않고, 서로끼리는 같다', () => {
    for (const agentName of ['사용자', '외부', '알 수 없음']) {
      expect(sameAgent({ agentName, agentId: '1' }, { agentName })).toBe(false)
      expect(sameAgent({ agentName }, { agentName, agentId: '1' })).toBe(false)
      expect(sameAgent({ agentName }, { agentName })).toBe(true)
      expect(sameAgent({ agentName, agentId: '1' }, { agentName, agentId: '1' })).toBe(true)
    }
  })

  it('id 없는 후보가 섞여도 id가 다른 에이전트를 하나로 보지 않는다', () => {
    const bare = { agentName: 'A' }
    const first = { agentName: 'A', agentId: '1' }
    const second = { agentName: 'A', agentId: '2' }
    expect(attributeActor([bare, first, second])).toEqual({ agentName: '알 수 없음' })
    expect(attributeActor([bare, first])).toEqual(first)
  })
})
