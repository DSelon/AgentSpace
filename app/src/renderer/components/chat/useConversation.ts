import { useEffect, useRef, useState } from 'react'
import type { ChatItem } from '../../../shared/types'

/** 대화 하나의 내용: 저장된 줄 + 실시간으로 오는 줄·글자·출력 토큰 수. onCleared는 /clear로 비워질 때 */
export function useConversation(agentId: string, busy: boolean, onCleared: () => void): { items: ChatItem[]; streaming: string; outTokens: number } {
  const api = window.api
  const [items, setItems] = useState<ChatItem[]>([])
  const [streaming, setStreaming] = useState('')
  const [outTokens, setOutTokens] = useState(0) // 이번 턴에 모델이 낸 출력 토큰(실행 중에만)
  const tokBase = useRef(0) // 끝난 응답들의 합
  const tokCur = useRef(0) // 진행 중인 응답의 값
  const clearedRef = useRef(onCleared)
  clearedRef.current = onCleared

  useEffect(() => {
    let alive = true
    const removed = new Set<string>() // 불러오는 중에 지워진 줄
    void api.agentItems(agentId).then((list) => {
      if (!alive) return
      // 로딩 중에 도착한 이벤트와 합치되 id로 중복 제거
      setItems((prev) => {
        const seen = new Set(list.map((i) => i.id))
        return [...list, ...prev.filter((i) => !seen.has(i.id))].filter((i) => !removed.has(i.id))
      })
    })
    const off = api.onEvent((e) => {
      if (e.type === 'item' && e.agentId === agentId) {
        setItems((prev) => (prev.some((i) => i.id === e.item.id) ? prev : [...prev, e.item]))
        if (e.item.kind !== 'user') {
          setStreaming('')
        }
      } else if (e.type === 'itemUpdate' && e.agentId === agentId) {
        setItems((prev) => prev.map((i) => (i.id === e.item.id ? e.item : i)))
      } else if (e.type === 'itemRemove' && e.agentId === agentId) {
        removed.add(e.id)
        setItems((prev) => prev.filter((i) => i.id !== e.id))
      } else if (e.type === 'cleared' && e.agentId === agentId) {
        clearedRef.current()
        setItems([])
        setStreaming('')
      } else if (e.type === 'delta' && e.agentId === agentId) {
        setStreaming((s) => s + e.text)
      } else if (e.type === 'tokens' && e.agentId === agentId) {
        if (e.start) tokBase.current += tokCur.current
        tokCur.current = e.tokens
        setOutTokens(tokBase.current + tokCur.current)
      }
    })
    return () => {
      alive = false
      off()
    }
  }, [agentId, api])

  useEffect(() => {
    if (!busy) {
      setStreaming('')
      tokBase.current = 0
      tokCur.current = 0
      setOutTokens(0)
    }
  }, [busy])

  return { items, streaming, outTokens }
}
