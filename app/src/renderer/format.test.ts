import { describe, expect, it } from 'vitest'
import { formatReset, formatSize, modelLabel, statusView } from './format'

describe('formatReset', () => {
  const now = new Date(2026, 10, 15, 14, 0).getTime()
  it('24시간 이내면 시간만', () => {
    expect(formatReset(new Date(2026, 10, 15, 18, 5).getTime(), now)).toBe('18:05')
    expect(formatReset(new Date(2026, 10, 16, 0, 30).getTime(), now)).toBe('00:30')
  })
  it('24시간 초과면 날짜만', () => {
    expect(formatReset(new Date(2026, 10, 17, 9, 0).getTime(), now)).toBe('11/17')
    expect(formatReset(new Date(2026, 11, 1, 9, 0).getTime(), now)).toBe('12/01')
  })
  it('경계: 정확히 24시간은 시간, 1분 초과는 날짜', () => {
    expect(formatReset(now + 86_400_000, now)).toBe('14:00')
    expect(formatReset(now + 86_400_000 + 60_000, now)).toBe('11/16')
  })
  it('이미 지난 시각은 시간', () => {
    expect(formatReset(now - 1, now)).toBe('13:59')
    expect(formatReset(now - 3 * 86_400_000, now)).toBe('14:00')
  })
})

describe('modelLabel', () => {
  it('목록의 모델 이름으로, 없으면 대시', () => {
    expect(modelLabel('claude-opus-4-5-20251101', ['opus', 'sonnet'])).toBe('Opus')
    expect(modelLabel('foo-1', ['opus'])).toBe('foo-1')
    expect(modelLabel(undefined, ['opus'])).toBe('—')
  })
})

describe('statusView', () => {
  it('running 중 승인·질문 대기만 대기 중, 그 밖의 비실행 상태는 모두 휴식 중', () => {
    expect(statusView('running').tone).toBe('work')
    expect(statusView('running', true).tone).toBe('wait')
    for (const s of ['idle', 'waiting_limit', 'limited', 'error'] as const) expect(statusView(s, true).tone).toBe('rest')
  })
})

describe('formatSize', () => {
  const KB = 1024
  const MB = KB * 1024
  const GB = MB * 1024
  it('1024 미만은 B', () => {
    expect(formatSize(0)).toBe('0B')
    expect(formatSize(512)).toBe('512B')
    expect(formatSize(1023)).toBe('1023B')
  })
  it('소수 1자리, .0은 생략', () => {
    expect(formatSize(KB)).toBe('1KB')
    expect(formatSize(1536)).toBe('1.5KB')
    expect(formatSize(KB + 1)).toBe('1KB')
    expect(formatSize(Math.round(3.4 * MB))).toBe('3.4MB')
    expect(formatSize(2 * GB)).toBe('2GB')
  })
  it('반올림해 1024가 되면 다음 단위', () => {
    expect(formatSize(MB - 52)).toBe('1023.9KB')
    expect(formatSize(MB - 51)).toBe('1MB')
    expect(formatSize(MB - 1)).toBe('1MB')
    expect(formatSize(GB - 1)).toBe('1GB')
  })
  it('GB가 가장 큰 단위', () => {
    expect(formatSize(2048 * GB)).toBe('2048GB')
  })
})
