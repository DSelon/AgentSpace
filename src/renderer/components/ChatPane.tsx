import { useEffect, useRef, useState } from 'react'
import type { AgentMeta, ChatItem } from '../../shared/types'
import { formatWhen, STATUS_LABEL } from '../format'
import { Icon } from './Icons'

export function ChatPane({ agent }: { agent: AgentMeta }) {
  const api = window.api
  const [items, setItems] = useState<ChatItem[]>([])
  const [streaming, setStreaming] = useState('')
  const [text, setText] = useState('')
  const bottom = useRef<HTMLDivElement>(null)
  const busy = agent.status === 'running'

  useEffect(() => {
    let alive = true
    void api.agentItems(agent.id).then((list) => {
      if (!alive) return
      // 로딩 중에 도착한 이벤트와 합치되 id로 중복 제거
      setItems((prev) => {
        const seen = new Set(list.map((i) => i.id))
        return [...list, ...prev.filter((i) => !seen.has(i.id))]
      })
    })
    const off = api.onEvent((e) => {
      if (e.type === 'item' && e.agentId === agent.id) {
        setItems((prev) => (prev.some((i) => i.id === e.item.id) ? prev : [...prev, e.item]))
        if (e.item.kind !== 'user') setStreaming('')
      } else if (e.type === 'delta' && e.agentId === agent.id) {
        setStreaming((s) => s + e.text)
      }
    })
    return () => {
      alive = false
      off()
    }
  }, [agent.id, api])

  useEffect(() => {
    if (!busy) setStreaming('')
  }, [busy])

  useEffect(() => {
    bottom.current?.scrollIntoView({ block: 'end' })
  }, [items, streaming])

  const send = (): void => {
    const value = text.trim()
    if (!value || busy) return
    setText('')
    void api.sendMessage(agent.id, value).catch((e: Error) => alert(e.message))
  }

  return (
    <div className="chat">
      <div className="chat-head">
        <strong>{agent.name}</strong>
        <span className={`status ${agent.status}`}>{STATUS_LABEL[agent.status]}</span>
        {agent.waitUntil !== undefined && <span className="muted">재개 예정 {formatWhen(agent.waitUntil)}</span>}
        {busy && <button onClick={() => void api.stopAgent(agent.id)}>중단</button>}
        {!busy && agent.status !== 'idle' && <button onClick={() => void api.stopAgent(agent.id)}>대기 취소</button>}
      </div>
      <div className="messages">
        {items.map((i) => (
          <div key={i.id} className={`msg ${i.kind}`}>
            {i.kind === 'tool' ? (
              <>
                <span className="tool-name">{i.tool}</span> <span className="tool-summary">{i.text}</span>
              </>
            ) : (
              i.text
            )}
          </div>
        ))}
        {streaming && <div className="msg assistant streaming">{streaming}</div>}
        <div ref={bottom} />
      </div>
      <div className="composer">
        <textarea
          value={text}
          placeholder={busy ? '작업 중입니다…' : '메시지 입력 (Enter 전송, Shift+Enter 줄바꿈)'}
          disabled={busy}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              send()
            }
          }}
        />
        <button className="primary" disabled={busy || !text.trim()} onClick={send}><Icon name="send" />전송</button>
      </div>
    </div>
  )
}
