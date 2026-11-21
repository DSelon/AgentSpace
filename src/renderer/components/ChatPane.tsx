import { useEffect, useMemo, useRef, useState, type ClipboardEvent, type DragEvent, type MouseEvent } from 'react'
import { DEFAULT_PERMISSION, PERMISSION_MODES, type AgentMeta, type Attachment, type ChatItem, type CommandInfo } from '../../shared/types'
import { formatWhen, matchCommands, slashQuery, statusView } from '../format'
import { useDialogs } from './Dialogs'
import { Icon } from './Icons'
import { Popover } from './Popover'
import { splitTables } from '../chatTable'
import { ctxTip, toolPhase } from '../toolPhase'
import { isExternalLink, renderMarkdown } from '../markdown'
import { formatInput, toolDiff } from '../../core/toolDetail'

/** 도구 호출: 평소엔 1줄, 클릭하면 입력 전체(또는 diff)를 펼친다 */
function ToolItem({ item }: { item: ChatItem }) {
  const [open, setOpen] = useState(false)
  const diff = useMemo(() => (open ? toolDiff(item.tool, item.input) : undefined), [open, item.tool, item.input])
  const json = open && !diff ? formatInput(item.input) || item.text : ''
  return (
    <>
      <button className="tool-head" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <Icon name="chevron" size={11} className={open ? 'tool-caret open' : 'tool-caret'} />
        <span className="tool-name">{item.tool}</span>
        <span className="tool-summary ellipsis">{item.text}</span>
      </button>
      {diff && (
        <div className="tool-diff">
          {diff.map((l, k) => <div key={k} className={`diff-line ${l.type}`}><span className="diff-sign">{l.type === 'add' ? '+' : l.type === 'del' ? '−' : ' '}</span>{l.text || ' '}</div>)}
        </div>
      )}
      {open && !diff && <pre className="tool-json">{json}</pre>}
    </>
  )
}

/** Agent 도구 호출이면 보낸 지시(prompt)와 대상 정보, 아니면 undefined */
function agentCall(item: ChatItem): { prompt: string; to: string; type?: string } | undefined {
  if (item.kind !== 'tool' || item.tool !== 'Agent' || typeof item.input !== 'object' || item.input === null) return undefined
  const { prompt, description, subagent_type: type } = item.input as Record<string, unknown>
  if (typeof prompt !== 'string') return undefined
  return { prompt, to: typeof description === 'string' ? description : '', type: typeof type === 'string' ? type : undefined }
}

/** 이미지 한 장의 최대 크기(Claude API 제한) */
const MAX_IMAGE_BYTES = 5 * 1024 * 1024

/** assistant 본문: 표 구간만 표로, 나머지는 평문 그대로 */
function AssistantText({ text }: { text: string }) {
  const segs = useMemo(() => splitTables(text).map((s) => (s.type === 'table' ? { ...s, html: renderMarkdown(s.text) } : s)), [text])
  const onClick = (e: MouseEvent<HTMLDivElement>): void => {
    const a = (e.target as HTMLElement).closest('a')
    if (!a) return
    e.preventDefault()
    const href = a.getAttribute('href') ?? ''
    if (isExternalLink(href)) void window.api.openExternal(href)
  }
  return (
    <>
      {segs.map((s, k) => 'html' in s
        ? <div key={k} className="md msg-table" onClick={onClick} dangerouslySetInnerHTML={{ __html: s.html }} />
        : <span key={k}>{s.text}</span>)}
    </>
  )
}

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
  const area = useRef<HTMLTextAreaElement>(null)
  // 입력 내용에 맞춰 높이를 늘린다(최대 160px, 넘으면 내부 스크롤)
  useEffect(() => {
    const el = area.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(Math.max(el.scrollHeight, 30), 160)}px`
  }, [text])
  const [pending, setPending] = useState<Pending[]>([])
  const [dragging, setDragging] = useState(false)
  const [commands, setCommands] = useState<CommandInfo[]>()
  const [pick, setPick] = useState(0)
  const [modeRect, setModeRect] = useState<DOMRect>() // 권한 모드 드롭다운 기준 위치(열려 있을 때만)
  const [closedFor, setClosedFor] = useState<string>() // Esc로 닫은 입력값(그 값이 바뀌면 다시 열린다)
  const fileInput = useRef<HTMLInputElement>(null)
  const messagesEl = useRef<HTMLDivElement>(null)
  const stick = useRef(true) // 맨 아래를 보고 있을 때만 새 내용을 따라간다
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
        stick.current = true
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

  const toBottom = (): void => {
    const el = messagesEl.current
    if (el && stick.current) el.scrollTop = el.scrollHeight
  }
  const onScroll = (): void => {
    const el = messagesEl.current
    if (el) stick.current = el.scrollHeight - el.scrollTop - el.clientHeight <= 40
  }
  useEffect(toBottom, [items, streaming])
  useEffect(() => {
    const el = messagesEl.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => { if (el.clientHeight > 0) toBottom() })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const thinkBody = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (thinkBody.current) thinkBody.current.scrollTop = thinkBody.current.scrollHeight
  }, [thinking, thinkOpen])
  const thinkLine = thinking.trim().split('\n').pop() ?? ''
  const hasThinking = thinking.trim() !== ''
  // 생각 텍스트가 없을 때(도구 실행 중 등) 보여 줄 현재 단계: 마지막 항목이 도구 호출이면 그것
  const last = items[items.length - 1]
  const lastTool = last?.kind === 'tool' ? last : undefined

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
    stick.current = true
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
        {!readOnly && !busy && agent.status !== 'idle' && <button onClick={() => void api.stopAgent(agent.id)}>대기 취소</button>}
        <span className="spacer" />
        {agent.contextPercent !== undefined && (
          <span className={`ctx-chip${agent.contextPercent >= 90 ? ' err' : agent.contextPercent >= 80 ? ' warn' : ''}`} title={ctxTip(agent.contextPercent, agent.contextMax)}>컨텍스트 {agent.contextPercent}%</span>
        )}
        {!readOnly && (
          <button className="chip mode-chip" data-pop-trigger title="권한 모드" onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setModeRect((p) => (p ? undefined : r)) }}>
            {(PERMISSION_MODES.find((p) => p.id === (agent.permissionSetting || DEFAULT_PERMISSION)) ?? PERMISSION_MODES[0]).label}<Icon name="down" size={10} />
          </button>
        )}
        {modeRect && (
          <Popover anchor={modeRect} onClose={() => setModeRect(undefined)} className="mode-pop">
            {PERMISSION_MODES.map((m) => {
              const on = m.id === (agent.permissionSetting || DEFAULT_PERMISSION)
              return (
                <button key={m.id} className={on ? 'opt mode-opt on' : 'opt mode-opt'} onClick={() => { setModeRect(undefined); void api.updateAgent(agent.id, { permission: m.id }).catch((e: Error) => notify(e.message)) }}>
                  <span className="mode-text"><b>{m.label}</b><span>{m.desc}</span></span>
                  {on && <Icon name="check" size={13} />}
                </button>
              )
            })}
          </Popover>
        )}
      </div>
      <div className="messages" ref={messagesEl} onScroll={onScroll}>
        {items.map((i) => { const call = agentCall(i); return (
          <div key={i.id} className={`msg ${call ? 'peer' : i.kind}`}>
            {call ? (
              <>
                <span className="peer-from" title="Agent 호출로 보낸 지시">{call.to}{call.type && <em> · {call.type}</em>}</span>
                {call.prompt}
                <time className="msg-time" title={new Date(i.ts).toLocaleString()}>{formatWhen(i.ts)}</time>
              </>
            ) : i.kind === 'tool' ? (
              <ToolItem item={i} />
            ) : (
              <>
                {i.kind === 'peer' && <span className="peer-from" title="SendMessage로 받은 메시지">{i.from ?? '알 수 없음'}</span>}
                {i.images && (
                  <span className="msg-images">
                    {i.images.map((src, k) => <img key={k} src={src} alt="첨부 이미지" onLoad={toBottom} />)}
                  </span>
                )}
                {i.kind === 'assistant' || i.kind === 'peer' ? <AssistantText text={i.text} /> : i.text}
                {i.files && (
                  <span className="msg-files">
                    {i.files.map((n, k) => (
                      <span key={k} className="file-chip"><Icon name="file" size={11} /><span className="ellipsis">{n}</span></span>
                    ))}
                  </span>
                )}
                {(i.kind === 'user' || i.kind === 'assistant' || i.kind === 'peer') && <time className="msg-time" title={new Date(i.ts).toLocaleString()}>{formatWhen(i.ts)}</time>}
              </>
            )}
          </div>
        ) })}
        {streaming && <div className="msg assistant streaming"><AssistantText text={streaming} /></div>}
      </div>
      {!readOnly && <div className={dragging ? 'composer-box drop' : 'composer-box'} onDragOver={(e) => { e.preventDefault(); setDragging(true) }} onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragging(false) }} onDrop={onDrop}>
        {(agent.approvals ?? []).map((r) => (
          <div key={r.id} className="approval">
            <div className="approval-head"><Icon name="alert" size={13} /><b>{r.tool}</b><span>승인 요청</span></div>
            {r.detail && <pre className="approval-detail">{r.detail}</pre>}
            <div className="approval-actions">
              <button className="primary" onClick={() => void api.answerApproval(agent.id, r.id, 'allow')}>이번만 허용</button>
              {r.canAlways && <button onClick={() => void api.answerApproval(agent.id, r.id, 'always')}>항상 허용</button>}
              <button className="danger" onClick={() => void api.answerApproval(agent.id, r.id, 'deny')}>거부</button>
            </div>
          </div>
        ))}
        {busy && (
          <div className={hasThinking && thinkOpen ? 'thinking open' : 'thinking'}>
            <button className="think-head" disabled={!hasThinking} aria-expanded={hasThinking && thinkOpen} title={hasThinking ? (thinkOpen ? '접기' : '펼치기') : undefined} onClick={() => setThinkOpen((o) => !o)}>
              <Icon name="sparkle" size={13} className="think-ico" />
              <span className="think-label">{hasThinking ? '생각 중' : toolPhase(lastTool?.tool)}</span>
              {hasThinking && !thinkOpen && <span className="think-line ellipsis">{thinkLine}</span>}
              {hasThinking && <Icon name="chevron" size={12} className="think-caret" />}
            </button>
            {hasThinking && thinkOpen && <div ref={thinkBody} className="think-body">{thinking.trim()}</div>}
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
          <button className="icon-btn comp-btn" title="파일·사진 첨부" aria-label="파일·사진 첨부" onClick={() => fileInput.current?.click()}><Icon name="plus" size={18} /></button>
          <textarea
            ref={area}
            rows={1}
            value={text}
            placeholder={busy ? 'Enter 키를 눌러 대기열에 추가하세요' : '메시지'}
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
          {(text.trim() !== '' || pending.length > 0) && <button className="icon-btn comp-btn comp-send" title="전송 (Enter)" aria-label="전송" onClick={send}><Icon name="enter" size={18} /></button>}
          {busy && <button className="icon-btn comp-btn comp-stop" title="중단" aria-label="중단" onClick={() => void api.stopAgent(agent.id)}><Icon name="stop" size={16} /></button>}
        </div>
      </div>}
    </div>
  )
}
