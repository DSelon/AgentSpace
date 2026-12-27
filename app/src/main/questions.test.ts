import { describe, expect, it, vi } from 'vitest'
import { QuestionQueue, SKIPPED_TEXT, answerText, parseQuestions, questionText } from './questions'

const input = {
  questions: [
    { question: '무엇이 좋나요?', header: '선택', multiSelect: false, options: [{ label: '고양이', description: 'a', preview: 'P' }, { label: '강아지', description: 'b' }] },
    { question: '무엇을 켤까요?', header: '기능', multiSelect: true, options: [{ label: 'A', description: '' }, { label: 'B', description: '' }] }
  ]
}

describe('QuestionQueue', () => {
  it('답을 질문 문구 -> 라벨로 돌려주고 다중은 ", "로 잇는다', async () => {
    const onChange = vi.fn()
    const q = new QuestionQueue(onChange)
    const p = q.request('a', input)
    expect(q.list('a')[0].questions).toHaveLength(2)
    expect(q.answer('a', q.list('a')[0].id, [['고양이'], ['A', '기타 입력']])).toBe(true)
    const r = await p
    expect(r).toMatchObject({ behavior: 'allow', updatedInput: { answers: { '무엇이 좋나요?': '고양이', '무엇을 켤까요?': 'A, 기타 입력' }, annotations: { '무엇이 좋나요?': { preview: 'P' } } } })
    expect(q.list('a')).toHaveLength(0)
    expect(onChange).toHaveBeenCalledTimes(2)
  })
  it('건너뛰기는 deny, 없는 요청은 false', async () => {
    const q = new QuestionQueue(() => undefined)
    const p = q.request('a', input)
    expect(q.answer('a', 'nope', null)).toBe(false)
    q.answer('a', q.list('a')[0].id, null)
    expect((await p).behavior).toBe('deny')
  })
  it('clear·abort는 deny로 정리하고 잘못된 입력은 즉시 deny', async () => {
    const q = new QuestionQueue(() => undefined)
    const p = q.request('a', input)
    q.clear('a')
    expect((await p).behavior).toBe('deny')
    const ac = new AbortController()
    const p2 = q.request('a', input, { signal: ac.signal })
    ac.abort()
    expect((await p2).behavior).toBe('deny')
    expect((await q.request('a', {})).behavior).toBe('deny')
    expect(q.list('a')).toHaveLength(0)
  })
  it('parseQuestions는 4개까지만, 형식 틀린 항목은 버린다', () => {
    expect(parseQuestions({ questions: [null, { question: 1 }, ...Array(6).fill(input.questions[0])] })).toHaveLength(4)
  })
})

describe('답 말풍선', () => {
  it('질문 내용은 빼고 답만: 여럿이면 줄마다, 하나면 한 줄', () => {
    const qs = parseQuestions(input)
    const text = answerText(qs, [['고양이'], ['A', '기타 입력']])
    expect(text).toBe('고양이\nA, 기타 입력')
    expect(text).not.toContain('무엇이 좋나요?')
    expect(answerText(qs.slice(0, 1), [['강아지']])).toBe('강아지')
  })
  it('답하면 onAnswered로 글과 서브 id가 전달되고 건너뛰기는 안내 문구', async () => {
    const got: unknown[] = []
    const q = new QuestionQueue(() => undefined, (a, t, s) => got.push([a, t, s]))
    void q.request('a', { questions: [input.questions[0]] }, { sub: 'S1' })
    q.answer('a', q.list('a')[0].id, [['고양이']])
    void q.request('a', input)
    q.answer('a', q.list('a')[0].id, null)
    expect(got).toEqual([['a', '고양이', 'S1'], ['a', SKIPPED_TEXT, undefined]])
  })
  it('중단·정리(clear)로 끝난 질문은 말풍선을 남기지 않는다', () => {
    const onAnswered = vi.fn()
    const q = new QuestionQueue(() => undefined, onAnswered)
    void q.request('a', input)
    q.clear('a')
    expect(onAnswered).not.toHaveBeenCalled()
  })
})

describe('질문 말풍선', () => {
  it('질문 문구를 줄마다 잇는다', () => {
    const qs = parseQuestions(input)
    expect(questionText(qs)).toBe('무엇이 좋나요?\n무엇을 켤까요?')
    expect(questionText(qs.slice(0, 1))).toBe('무엇이 좋나요?')
  })
  it('유효한 질문이 들어갈 때 답보다 먼저 onAsked가 글과 서브 id로 호출된다', () => {
    const got: unknown[] = []
    const q = new QuestionQueue(() => undefined, (a, t) => got.push(['답', a, t]), (a, t, s) => got.push(['질문', a, t, s]))
    void q.request('a', { questions: [input.questions[0]] }, { sub: 'S1' })
    q.answer('a', q.list('a')[0].id, [['고양이']])
    expect(got).toEqual([['질문', 'a', '무엇이 좋나요?', 'S1'], ['답', 'a', '고양이']])
  })
  it('형식 오류·이미 중단된 요청은 onAsked를 부르지 않는다', async () => {
    const onAsked = vi.fn()
    const q = new QuestionQueue(() => undefined, undefined, onAsked)
    await q.request('a', {})
    const ac = new AbortController()
    ac.abort()
    await q.request('a', input, { signal: ac.signal })
    expect(onAsked).not.toHaveBeenCalled()
  })
})
