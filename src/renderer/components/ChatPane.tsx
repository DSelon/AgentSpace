import { useEffect, useMemo, useRef, useState, type ClipboardEvent, type DragEvent } from 'react'
import type { AgentMeta, Attachment, ChatItem, CommandInfo } from '../../shared/types'
import { formatWhen, matchCommands, slashQuery, statusView } from '../format'
import { useDialogs } from './Dialogs'
import { Icon } from './Icons'

/** 이미지 한 장의 최대 크기(Claude API 제한) */
const MAX_IMAGE_BYTES = 5 * 1024 * 1024

/** 말풍선에 보여 줄 축소본의 긴 변(px) */
const THUMB_SIZE = 480

interface Pending extends Attachment {
  key: string
  /** 이미지 썸네일(data URL) */
  preview?: string
}

/** 이미지를 긴 변 THUMB_SIZE 이하로 줄인 data URL로 만든다(실패하면 undefined) */
const makeThumb = async (file: File): Promise<string | undefined> => {
  try {
    const bmp = await createImageBitmap(file)
    const k = Math.min(1, THUMB_SIZE / Math.max(bmp.width, bmp.height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(bmp.width * k))
    canvas.height = Math.max(1, Math.round(bmp.height * k))
    canvas.getContext('2d')?.drawImage(bmp, 0, 0, canvas.width, canvas.height)
    bmp.close()
    return canvas.toDataURL('image/webp', 0.82)
  } catch {
    return undefined
  }
}

const readBase64 = (file: File): Promise<string> =>
  new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result).split(',')[1] ?? '')
    r.onerror = () => reject(r.error)
    r.readAsDataURL(file)
  })

/** readOnly: 서브에이전트 대화처럼 보기만 하는 창(중단·입력 없음) */
export function ChatPane({ agent, readOnly = false }: { agent: AgentMeta; readOnly?: boolean }) {
  const api = window.api
  const { notify } = useDialogs()
  const [items, setItems] = useState<ChatItem[]>([])
  const [streaming, setStreaming] = useState('')
  const [thinking, setThinking] = useState('') // 생각 중인 내용(실행 중에만)
  const [thinkOpen, setThinkOpen] = useState(false)
  const [text, setText] = useState('')
  const [pending, setPending] = useState<Pending[]>([])
  const [dragging, setDragging] = useState(false)
  const [commands, setCommands] = useState<CommandInfo[]>()
  const [pick, setPick] = useState(0)
  const [closedFor, setClosedFor] = useState<string>() // Esc로 닫은 입력값(그 값이 바뀌면 다시 열린다)
  const fileInput = useRef<HTMLInputElement>(null)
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
        if (e.item.kind !== 'user') {
          setStreaming('')
          setThinking('')
        }
      } else if (e.type === 'cleared' && e.agentId === agent.id) {
        setItems([])
        setStreaming('')
        setThinking('')
      } else if (e.type === 'delta' && e.agentId === agent.id) {
        setStreaming((s) => s + e.text)
        setThinking('') // 답이 나오기 시작하면 생각 표시는 끝
      } else if (e.type === 'thinking' && e.agentId === agent.id) {
        setThinking((s) => s + e.text)
      }
    })
    return () => {
      alive = false
      off()
    }
  }, [agent.id, api])

  useEffect(() => {
    if (!busy) {
      setStreaming('')
      setThinking('')
    }
  }, [busy])

  useEffect(() => {
    bottom.current?.scrollIntoView({ block: 'end' })
  }, [items, streaming])
  const thinkBody = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (thinkBody.current) thinkBody.current.scrollTop = thinkBody.current.scrollHeight
  }, [thinking, thinkOpen])
  const thinkLine = thinking.trim().split('\n').pop() ?? ''

  const query = slashQuery(text)
  const matches = useMemo(() => (query === undefined || !commands ? [] : matchCommands(commands, query)), [commands, query])
  const menuOpen = matches.length > 0 && closedFor !== text
  useEffect(() => setPick(0), [query])
  // '/'를 처음 입력할 때 SDK에서 명령 목록을 받아 둔다(실패하면 다음 입력 때 다시 시도)
  useEffect(() => {
    if (query !== undefined && !commands) void api.listCommands().then(setCommands).catch(() => undefined)
  }, [query, commands, api])

  const choose = (c: CommandInfo): void => {
    setText(`/${c.name} `)
    setClosedFor(undefined)
  }

  const addFiles = async (files: File[]): Promise<void> => {
    const added: Pending[] = []
    for (const f of files) {
      const path = api.pathForFile(f) || undefined
      const isImage = /^image\/(png|jpeg|gif|webp)$/.test(f.type)
      if (isImage && f.size > MAX_IMAGE_BYTES) {
        void notify(`이미지는 5MB 이하만 첨부할 수 있습니다: ${f.name}`)
        continue
      }
      if (!isImage && !path) {
        void notify(`디스크에 있는 파일만 첨부할 수 있습니다: ${f.name}`)
        continue
      }
      const key = path ?? `${f.name}:${f.size}:${f.lastModified}:${Math.random()}`
      if (path && pending.some((p) => p.path === path)) continue
      const data = isImage ? await readBase64(f) : undefined
      const thumb = isImage ? await makeThumb(f) : undefined
      added.push({ key, name: f.name || '이미지', mime: f.type || undefined, path, data, thumb, preview: data ? `data:${f.type};base64,${data}` : undefined })
    }
    if (added.length > 0) setPending((p) => [...p, ...added])
  }
  const onDrop = (e: DragEvent): void => {
    e.preventDefault()
    setDragging(false)
    void addFiles([...e.dataTransfer.files])
  }
  const onPaste = (e: ClipboardEvent): void => {
    if (e.clipboardData.files.length === 0) return
    e.preventDefault()
    void addFiles([...e.clipboardData.files])
  }

  const send = (): void => {
    const value = text.trim()
    if (!value && pending.length === 0) return
    const attachments = pending.map(({ name, mime, path, data, thumb }) => ({ name, mime, path, data, thumb }))
    setText('')
    setPending([])
    void api.sendMessage(agent.id, value, attachments).catch((e: Error) => notify(e.message))
  }

  return (
    <div className="chat">
      <div className="chat-head">
        <strong>{agent.name}</strong>
        <span className={`status ${statusView(agent.status, agent.awaiting).tone}`}>{statusView(agent.status, agent.awaiting).label}</span>
        {agent.waitUntil !== undefined && <span className="muted">재개 예정 {formatWhen(agent.waitUntil)}</span>}
        {!readOnly && busy && <button onClick={() => void api.stopAgent(agent.id)}>중단</button>}
        {!readOnly && !busy && agent.status !== 'idle' && <button onClick={() => void api.stopAgent(agent.id)}>대기 취소</button>}
      </div>
      <div className="messages">
        {items.map((i) => (
          <div key={i.id} className={`msg ${i.kind}`}>
            {i.kind === 'tool' ? (
              <>
                <span className="tool-name">{i.tool}</span> <span className="tool-summary">{i.text}</span>
              </>
            ) : (
              <>
                {i.images && (
                  <span className="msg-images">
                    {i.images.map((src, k) => <img key={k} src={src} alt="첨부 이미지" />)}
                  </span>
                )}
                {i.text}
                {i.files && (
                  <span className="msg-files">
                    {i.files.map((n, k) => (
                      <span key={k} className="file-chip"><Icon name="file" size={11} /><span className="ellipsis">{n}</span></span>
                    ))}
                  </span>
                )}
                {(i.kind === 'user' || i.kind === 'assistant') && <time className="msg-time" title={new Date(i.ts).toLocaleString()}>{formatWhen(i.ts)}</time>}
              </>
            )}
          </div>
        ))}
        {streaming && <div className="msg assistant streaming">{streaming}</div>}
        <div ref={bottom} />
      </div>
      {!readOnly && <div className={dragging ? 'composer-box drop' : 'composer-box'} onDragOver={(e) => { e.preventDefault(); setDragging(true) }} onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragging(false) }} onDrop={onDrop}>
        {busy && thinking.trim() !== '' && (
          <div className={thinkOpen ? 'thinking open' : 'thinking'}>
            <button className="think-head" aria-expanded={thinkOpen} title={thinkOpen ? '접기' : '펼치기'} onClick={() => setThinkOpen((o) => !o)}>
              <Icon name="sparkle" size={13} className="think-ico" />
              <span className="think-label">생각 중</span>
              {!thinkOpen && <span className="think-line ellipsis">{thinkLine}</span>}
              <Icon name="chevron" size={12} className="think-caret" />
            </button>
            {thinkOpen && <div ref={thinkBody} className="think-body">{thinking.trim()}</div>}
          </div>
        )}
        {menuOpen && (
          <ul className="slash-menu" role="listbox">
            {matches.map((c, i) => (
              <li key={c.name} role="option" aria-selected={i === pick} className={i === pick ? 'slash-item on' : 'slash-item'} ref={(el) => { if (el && i === pick) el.scrollIntoView({ block: 'nearest' }) }} onMouseEnter={() => setPick(i)} onMouseDown={(e) => { e.preventDefault(); choose(c) }}>
                <b>/{c.name}</b>
                <span className="ellipsis">{c.description}</span>
              </li>
            ))}
          </ul>
        )}
        {pending.length > 0 && (
          <div className="attach-strip">
            {pending.map((p) => (
              <span key={p.key} className="file-chip" title={p.path ?? p.name}>
                {p.preview ? <img src={p.preview} alt="" /> : <Icon name="file" size={12} />}
                <span className="ellipsis">{p.name}</span>
                <button className="icon-btn ghost" aria-label="첨부 제거" title="첨부 제거" onClick={() => setPending((l) => l.filter((x) => x.key !== p.key))}><Icon name="close" size={11} /></button>
              </span>
            ))}
          </div>
        )}
        <div className="composer">
          <input ref={fileInput} type="file" multiple hidden data-attach onChange={(e) => { void addFiles([...(e.target.files ?? [])]); e.target.value = '' }} />
          <button className="icon-btn" title="파일·사진 첨부" aria-label="파일·사진 첨부" onClick={() => fileInput.current?.click()}><Icon name="paperclip" size={15} /></button>
          <textarea
            value={text}
            placeholder="메시지"
            onChange={(e) => setText(e.target.value)}
            onPaste={onPaste}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return
              if (menuOpen) {
                if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                  e.preventDefault()
                  setPick((p) => (p + (e.key === 'ArrowDown' ? 1 : matches.length - 1)) % matches.length)
                  return
                }
                if (e.key === 'Escape') {
                  setClosedFor(text)
                  return
                }
                const cur = matches[pick]
                if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey && text !== `/${cur.name}`)) {
                  e.preventDefault()
                  choose(cur)
                  return
                }
              }
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                send()
              }
            }}
          />
          <button className="primary" disabled={(!text.trim() && pending.length === 0)} onClick={send}><Icon name="send" />전송</button>
        </div>
      </div>}
    </div>
  )
}
