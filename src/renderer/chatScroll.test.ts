import { describe, expect, it } from 'vitest'
import { cardScrollDelta, nextStick } from './chatScroll'

describe('nextStick(채팅 새 내용 따라가기, b092d64)', () => {
  // 내용 1000, 보이는 높이 400: 맨 아래는 scrollTop 600
  const at = (scrollTop: number, scrollHeight = 1000) => ({ scrollTop, scrollHeight, clientHeight: 400 })

  it('정확히 맨 아래(거리 0)와 1px 위는 위로 올렸어도 따라간다', () => {
    expect(nextStick(at(600), 700, false)).toBe(true)
    expect(nextStick(at(599), 700, false)).toBe(true)
  })

  it('임계값 경계: 맨 아래에서 40px까지는 따라가고, 41px부터는 위로 올렸으면 멈춘다', () => {
    expect(nextStick(at(560), 600, true)).toBe(true)
    expect(nextStick(at(559), 600, true)).toBe(false)
  })

  it('맨 아래에서 멀면 1px이라도 위로 올렸을 때 멈춘다', () => {
    expect(nextStick(at(300), 301, true)).toBe(false)
  })

  it('맨 아래에서 멀어도 위로 올리지 않았으면 지금 값을 그대로 둔다(내용이 늘어난 뒤 늦게 온 scroll 이벤트, 덜 내림)', () => {
    expect(nextStick(at(559), 559, true)).toBe(true)
    expect(nextStick(at(559), 559, false)).toBe(false)
    expect(nextStick(at(400), 300, false)).toBe(false)
    expect(nextStick(at(400), 300, true)).toBe(true)
  })

  it('scroll 이벤트 흐름: 맨 아래면 따라감 → 내용이 늘어도 유지 → 휠로 올리면 멈춤 → 내용이 늘어도 멈춤 → 다시 맨 아래 근처로 내리면 따라감', () => {
    // ChatPane onScroll과 같이 매 이벤트 뒤 lastTop을 갱신한다
    let stick = true
    let lastTop = 0
    const events: [number, number][] = [
      [600, 1000], // 맨 아래
      [600, 1500], // 내용이 늘어난 뒤 늦게 온 이벤트(거리 500)
      [1100, 1500], // 따라가 맨 아래로
      [1000, 1500], // 휠로 위로(거리 100)
      [1000, 2000], // 멈춘 동안 내용이 늘어남
      [1500, 2000], // 아래로 내렸지만 거리 100
      [1560, 2000] // 거리 40
    ]
    const seen = events.map(([top, height]) => {
      stick = nextStick(at(top, height), lastTop, stick)
      lastTop = top
      return stick
    })
    expect(seen).toEqual([true, true, true, false, false, false, true])
  })
})

describe('cardScrollDelta(질문 이동 시 카드 하단 보이기, 5d37f94)', () => {
  // 스크롤 영역 화면 좌표 100~600, 아래 안쪽 여백 16: 보이는 아래 끝 584, 보이는 높이 484
  const box = { top: 100, bottom: 600 }
  const pad = 16

  it('카드가 이미 다 보이면 스크롤하지 않는다', () => {
    expect(cardScrollDelta({ top: 200, bottom: 500 }, box, pad)).toBe(0)
  })

  it('경계: 카드 하단이 보이는 아래 끝과 같으면 0, 1px 넘으면 1px 내린다', () => {
    expect(cardScrollDelta({ top: 300, bottom: 584 }, box, pad)).toBe(0)
    expect(cardScrollDelta({ top: 300, bottom: 585 }, box, pad)).toBe(1)
  })

  it('아래 안쪽 여백만큼 더 내린다(여백 0이면 영역 아래 끝 기준)', () => {
    expect(cardScrollDelta({ top: 300, bottom: 601 }, box, 0)).toBe(1)
    expect(cardScrollDelta({ top: 300, bottom: 601 }, box, pad)).toBe(17)
  })

  it('보이는 영역보다 작은 카드는 하단이 보일 만큼만 내린다', () => {
    expect(cardScrollDelta({ top: 400, bottom: 700 }, box, pad)).toBe(116)
  })

  it('카드 높이가 보이는 높이와 같으면 상단·하단이 모두 맞고, 1px 크면 상단이 영역 위 끝에 맞을 만큼만 내린다', () => {
    expect(cardScrollDelta({ top: 300, bottom: 784 }, box, pad)).toBe(200)
    expect(cardScrollDelta({ top: 300, bottom: 785 }, box, pad)).toBe(200)
  })

  it('보이는 영역보다 큰 카드는 상단이 영역 위 끝에 올 때까지만 내린다', () => {
    expect(cardScrollDelta({ top: 300, bottom: 1300 }, box, pad)).toBe(200)
  })

  it('영역 아래로 완전히 벗어난 카드: 작으면 하단 기준, 크면 상단 기준으로 내린다', () => {
    expect(cardScrollDelta({ top: 700, bottom: 900 }, box, pad)).toBe(316)
    expect(cardScrollDelta({ top: 700, bottom: 1400 }, box, pad)).toBe(600)
  })

  it('영역 위로 완전히 벗어난 카드는 스크롤하지 않는다', () => {
    expect(cardScrollDelta({ top: -300, bottom: 50 }, box, pad)).toBe(0)
  })

  it('현재 동작(기존 문제): 큰 카드의 상단이 이미 영역 위 끝에 있거나 위로 넘어가 있으면 하단이 가려져도 스크롤하지 않고, 상단(질문 제목)을 보이게 올리지도 않는다', () => {
    expect(cardScrollDelta({ top: 100, bottom: 900 }, box, pad)).toBe(0)
    expect(cardScrollDelta({ top: 50, bottom: 900 }, box, pad)).toBe(0)
  })
})
