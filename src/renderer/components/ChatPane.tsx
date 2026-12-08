import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent, type MouseEvent } from 'react'
import { defaultPermissionOf, permissionModesOf, type AgentMeta, type Attachment, type ChatItem, type CommandInfo, type QuestionRequest } from '../../shared/types'
import { formatWhen, matchCommands, slashQuery, splitSkill, statusView } from '../format'
import { useDialogs } from './Dialogs'
import { Icon } from './Icons'
import { Initials, ProviderMark } from './Initials'
import { Popover } from './Popover'
import { hideIncompleteImage, splitTables } from '../chatTable'
import { cardScrollDelta, nextStick } from '../chatScroll'
import { MermaidView } from './Mermaid'
import { ImageLightbox, zoomable } from './ImageLightbox'
import { FULL_SIZE, needsFull, scaledSize, THUMB_SIZE, zoomSrc } from '../../core/thumbSize'
import { ctxTip } from '../toolPhase'
import { SPINNER_VERBS } from '../spinnerVerbs'
import { isExternalLink, renderMarkdown } from '../markdown'
import { formatInput, toolDiff } from '../../core/toolDetail'

/** 글 맨 앞 스킬 문구(/work 등)만 파랗게 보이는 글 */
function SkillText({ text }: { text: string }) {
  const { skill, rest } = splitSkill(text)
  return skill ? <><span className="skill-text">{skill}</span>{rest}</> : <>{text}</>
}

/** 도구 호출: 평소엔 1줄, 클릭하면 입력 전체(또는 diff)를 펼친다 */
function ToolItem({ item, onImageLoad, onZoom }: { item: ChatItem; onImageLoad?: () => void; onZoom(src: string, alt: string): void }) {
  const [open, setOpen] = useState(false)
  const input = item.tool === 'ImageGeneration' && typeof item.input === 'object' && item.input !== null ? (item.input as { savedPath?: unknown; failure?: unknown }) : undefined
  const savedPath = typeof input?.savedPath === 'string' ? input.savedPath : undefined
  const failed = !!input?.failure
  const [image, setImage] = useState<string>()
  useEffect(() => {
    setImage(undefined)
    if (savedPath) void window.api.readGeneratedImage(savedPath).then(setImage)
  }, [savedPath])
  const diff = useMemo(() => (open ? toolDiff(item.tool, item.input) : undefined), [open, item.tool, item.input])
  const json = open && !diff ? formatInput(item.input) || item.text : ''
  return (
    <>
      <button className="tool-head" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <Icon name="chevron" size={11} className={open ? 'tool-caret open' : 'tool-caret'} />
        <span className="tool-name">{item.tool}</span>
        <span className={failed ? 'tool-summary tool-fail ellipsis' : 'tool-summary ellipsis'}>{item.text}</span>
      </button>
      {image && <img {...zoomable((s) => onZoom(s, item.text), image)} className="tool-image zoomable-img" aria-label={item.text} src={image} alt={item.text} onLoad={onImageLoad} />}
      {diff && (
        <div className="tool-diff">
          {diff.map((l, k) => <div key={k} className={`diff-line ${l.type}`}><span className="diff-sign">{l.type === 'add' ? '+' : l.type === 'del' ? '−' : ' '}</span>{l.text || ' '}</div>)}
        </div>
      )}
      {open && !diff && <pre className="tool-json">{json}</pre>}
    </>
  )
}

/** 이미지 한 장의 최대 크기(Claude API 제한) */
const MAX_IMAGE_BYTES = 5 * 1024 * 1024

/** 답변 속 마크다운 이미지 한 장. 프로젝트 안 파일만 읽히고, 읽기 실패·차단이면 alt를 점선 박스로 보인다 */
function ChatImage({ src, alt, onLoad, onZoom }: { src: string; alt: string; onLoad?: () => void; onZoom(src: string, alt: string): void }) {
  const [url, setUrl] = useState<string | null>()
  useEffect(() => {
    let alive = true
    setUrl(undefined)
    void window.api.readChatImage(src).then((u) => alive && setUrl(u ?? null))
    return () => { alive = false }
  }, [src])
  if (url === null) return <span className="img-blocked" title={src}><Icon name="image" size={12} />{alt || src}</span>
  if (url === undefined) return <span className="chat-image loading" aria-hidden="true" />
  return <img {...zoomable((s) => onZoom(s, alt), url)} className="chat-image zoomable-img" aria-label={alt || '사진'} src={url} alt={alt} onLoad={onLoad} onError={() => setUrl(null)} />
}

/** assistant 본문: 표 구간은 표로, 닫힌 mermaid 블록은 다이어그램으로, ![alt](경로)는 이미지로, 나머지는 평문 그대로 */
function AssistantText({ text, dark, streaming, onImageLoad, onZoom }: { text: string; dark: boolean; streaming?: boolean; onImageLoad?: () => void; onZoom(src: string, alt: string): void }) {
  const segs = useMemo(() => splitTables(streaming ? hideIncompleteImage(text) : text).map((s) => (s.type === 'table' ? { ...s, html: renderMarkdown(s.text) } : s)), [text, streaming])
  const onClick = (e: MouseEvent<HTMLDivElement>): void => {
    const a = (e.target as HTMLElement).closest('a')
    if (!a) return
    e.preventDefault()
    const href = a.getAttribute('href') ?? ''
    if (isExternalLink(href)) void window.api.openExternal(href)
  }
  return (
    <>
      {segs.map((s, k) => s.type === 'mermaid'
        ? <MermaidView key={k} code={s.text} dark={dark} />
        : s.type === 'image'
        ? <ChatImage key={k} src={s.text} alt={s.alt ?? ''} onLoad={onImageLoad} onZoom={onZoom} />
        : 'html' in s
        ? <div key={k} className="md msg-table" onClick={onClick} dangerouslySetInnerHTML={{ __html: s.html }} />
        : <span key={k}>{s.text}</span>)}
    </>
  )
}

/** 질문 도구(AskUserQuestion) 카드. 한 질문씩 넘겨 본다. 선택지는 라디오/체크박스, 마지막 '기타'는 선택하면 입력칸이 열린다 */
export function QuestionCard({ req, onAnswer }: { req: QuestionRequest; onAnswer: (answer: string[][] | null) => void }) {
  const qs = req.questions
  const [step, setStep] = useState(0)
  const [sel, setSel] = useState<number[][]>(() => qs.map(() => []))
  const [other, setOther] = useState<string[]>(() => qs.map(() => ''))
  const root = useRef<HTMLDivElement>(null)
  const multi = qs.length > 1
  const last = step === qs.length - 1
  const q = qs[step]
  const answered = (i: number): boolean => sel[i].length > 0 && (!sel[i].includes(qs[i].options.length) || other[i].trim() !== '')
  const missing = qs.map((_, i) => i).filter((i) => !answered(i))
  const canNext = answered(step) && (!last || missing.length === 0)
  // 질문을 넘겨 카드가 길어져 하단이 채팅 스크롤 영역 밖으로 나가면, 하단이 보일 만큼만 내린다(카드가 더 크면 상단까지만)
  const moved = useRef(false)
  useLayoutEffect(() => {
    if (!moved.current) { moved.current = true; return }
    const card = root.current
    const box = card?.closest<HTMLElement>('.messages')
    if (!card || !box) return
    const c = card.getBoundingClientRect()
    const b = box.getBoundingClientRect()
    const pad = parseFloat(getComputedStyle(box).paddingBottom) || 0
    const d = cardScrollDelta(c, b, pad)
    if (d > 0) box.scrollTop += d
  }, [step])
  const go = (i: number): void => {
    setStep(Math.min(Math.max(i, 0), qs.length - 1))
    // 이동 뒤 키보드로 바로 고를 수 있게 새 질문의 선택지에 포커스(스크롤은 건드리지 않는다)
    setTimeout(() => root.current?.querySelector<HTMLElement>('[tabindex="0"]')?.focus({ preventScroll: true }), 0)
  }
  const next = (): void => {
    if (!canNext) return
    if (!last) { go(step + 1); return }
    onAnswer(qs.map((x, i) => [...sel[i]].sort((a, b) => a - b).map((k) => (k === x.options.length ? other[i].trim() : x.options[k].label))))
  }
  const pick = (k: number): void => {
    setSel((cur) => cur.map((v, i) => {
      if (i !== step) return v
      if (!q.multiSelect) return [k]
      return v.includes(k) ? v.filter((x) => x !== k) : [...v, k]
    }))
    if (k === q.options.length) setTimeout(() => root.current?.querySelector<HTMLInputElement>('input.qother')?.focus({ preventScroll: true }), 0)
  }
  const onKey = (e: KeyboardEvent<HTMLDivElement>, k: number): void => {
    if (e.key === ' ' && !e.ctrlKey) { e.preventDefault(); pick(k); return }
    if (!['ArrowDown', 'ArrowUp', 'ArrowRight', 'ArrowLeft'].includes(e.key)) return
    e.preventDefault()
    const n = q.options.length + 1
    const to = (k + (e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : n - 1)) % n
    const row = e.currentTarget.parentElement?.children[to] as HTMLElement | undefined
    row?.focus({ preventScroll: true })
    if (!q.multiSelect) pick(to)
  }
  const rows = [...q.options.map((o) => ({ label: o.label, desc: o.description })), { label: '기타', desc: '' }]
  const focusable = sel[step][0] ?? 0
  return (
    <div className="qcard-wrap">
      <div className="qcard-badge"><span className="qcard-dot" />입력이 필요합니다</div>
      <div className="qcard" ref={root} onKeyDown={(e) => { if (e.key === 'Enter' && e.ctrlKey) { e.preventDefault(); next() } }}>
        <div className="qhead">
          <span className="qtitle">{q.question}</span>
          {multi && (
            <span className="qnav">
              <button className="qnav-btn" aria-label="이전 질문" disabled={step === 0} onClick={() => go(step - 1)}><Icon name="chevron" size={13} className="flip" /></button>
              <span className={answered(step) ? 'qnav-text' : 'qnav-text open'}>{qs.length}개 중 {step + 1}번째</span>
              <button className="qnav-btn" aria-label="다음 질문" disabled={last} onClick={() => go(step + 1)}><Icon name="chevron" size={13} /></button>
            </span>
          )}
        </div>
        <div key={step} role={q.multiSelect ? 'group' : 'radiogroup'} aria-label={q.question}>
          {rows.map((r, k) => {
            const on = sel[step].includes(k)
            const isOther = k === q.options.length
            return (
              <div key={k} role={q.multiSelect ? 'checkbox' : 'radio'} aria-checked={on} tabIndex={q.multiSelect || k === focusable ? 0 : -1} className={on ? 'qopt on' : 'qopt'} onClick={() => pick(k)} onKeyDown={(e) => onKey(e, k)}>
                <span className={q.multiSelect ? 'qmark box' : 'qmark'}>{q.multiSelect && on && <Icon name="check" size={11} />}</span>
                <span className="qtext">
                  <span className="qlabel">{r.label}</span>
                  {r.desc && <span className="qdesc">{r.desc}</span>}
                  {isOther && on && <input className="qother" value={other[step]} placeholder="직접 입력" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => { if (!(e.key === 'Enter' && e.ctrlKey)) e.stopPropagation() }} onChange={(e) => setOther((cur) => cur.map((v, i) => (i === step ? e.target.value : v)))} />}
                </span>
              </div>
            )
          })}
        </div>
        {last && multi && missing.length > 0 && (
          <div className="qmissing">
            <span>미답변</span>
            {missing.map((i) => <button key={i} className={i === step ? 'qmiss cur' : 'qmiss'} onClick={() => go(i)}>{i + 1}번</button>)}
          </div>
        )}
        <div className="qactions">
          <button className="qskip" onClick={() => onAnswer(null)}>건너뛰기</button>
          <button className="qsubmit" disabled={!canNext} onClick={next}>{last ? '제출' : '다음'}<kbd>Ctrl</kbd><kbd>↵</kbd></button>
        </div>
      </div>
    </div>
  )
}

interface Pending extends Attachment {
  key: string
  /** 이미지 썸네일(data URL) */
  preview?: string
}

/** 말풍선 축소본(480px)과, 원본이 더 크면 확대 보기용 큰 사본(1600px)을 만든다(실패하면 undefined) */
const makeThumbs = async (file: File): Promise<{ thumb: string; full?: string } | undefined> => {
  try {
    const bmp = await createImageBitmap(file)
    const render = (max: number, quality: number): string => {
      const { w, h } = scaledSize(bmp.width, bmp.height, max)
      const canvas = document.createElement('canvas')
      canvas.width = w
      canvas.height = h
      canvas.getContext('2d')?.drawImage(bmp, 0, 0, w, h)
      return canvas.toDataURL('image/webp', quality)
    }
    const out = { thumb: render(THUMB_SIZE, 0.82), full: needsFull(bmp.width, bmp.height) ? render(FULL_SIZE, 0.88) : undefined }
    bmp.close()
    return out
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

const VERB_MS = 4000
const randomVerb = (): string => SPINNER_VERBS[Math.floor(Math.random() * SPINNER_VERBS.length)]
const fmtElapsed = (sec: number): string => (sec < 60 ? `${sec}s` : `${Math.floor(sec / 60)}m ${sec % 60}s`)
const fmtTokens = (n: number): string => (n < 1000 ? String(n) : `${(n / 1000).toFixed(1)}k`)

/** 실행 중 표시: Claude CLI식 스피너 동사(무작위, 수 초마다 교체)와 경과 시간·출력 토큰. 실행 중에만 마운트한다 */
function Spinner({ tokens }: { tokens: number }) {
  const [verb, setVerb] = useState(randomVerb)
  const [sec, setSec] = useState(0)
  useEffect(() => {
    const t0 = Date.now()
    const tick = setInterval(() => setSec(Math.floor((Date.now() - t0) / 1000)), 1000)
    const swap = setInterval(() => setVerb(randomVerb), VERB_MS)
    return () => {
      clearInterval(tick)
      clearInterval(swap)
    }
  }, [])
  return (
    <div className="spinner">
      <Icon name="sparkle" size={13} className="spinner-ico" />
      <span className="spinner-verb">{verb}…</span>
      <span className="spinner-meta">({fmtElapsed(sec)}{tokens > 0 ? ` · ↓ ${fmtTokens(tokens)} tokens` : ''})</span>
    </div>
  )
}

/** readOnly: 서브에이전트 대화처럼 보기만 하는 창(중단·입력 없음) */
export function ChatPane({ agent, readOnly = false, dark }: { agent: AgentMeta; readOnly?: boolean; dark: boolean }) {
  const api = window.api
  const { notify } = useDialogs()
  const [items, setItems] = useState<ChatItem[]>([])
  const [streaming, setStreaming] = useState('')
  const [outTokens, setOutTokens] = useState(0) // 이번 턴에 모델이 낸 출력 토큰(실행 중에만)
  const tokBase = useRef(0) // 끝난 응답들의 합
  const tokCur = useRef(0) // 진행 중인 응답의 값
  const [text, setText] = useState('')
  const area = useRef<HTMLTextAreaElement>(null)
  const mirror = useRef<HTMLDivElement>(null)
  const typedSkill = splitSkill(text).skill !== ''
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
  const lastTop = useRef(0)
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
        }
      } else if (e.type === 'cleared' && e.agentId === agent.id) {
        stick.current = true
        setItems([])
        setStreaming('')
      } else if (e.type === 'delta' && e.agentId === agent.id) {
        setStreaming((s) => s + e.text)
      } else if (e.type === 'tokens' && e.agentId === agent.id) {
        if (e.start) tokBase.current += tokCur.current
        tokCur.current = e.tokens
        setOutTokens(tokBase.current + tokCur.current)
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
      tokBase.current = 0
      tokCur.current = 0
      setOutTokens(0)
    }
  }, [busy])

  const [zoomImg, setZoomImg] = useState<{ src: string; alt: string }>()
  const openZoom = (src: string, alt: string): void => setZoomImg({ src, alt })
  const closeZoom = useCallback(() => setZoomImg(undefined), [])
  const toBottom = (): void => {
    const el = messagesEl.current
    if (el && stick.current) el.scrollTop = el.scrollHeight
  }
  // 내용이 늘어난 뒤에 도착한 scroll 이벤트는 거리가 멀어 보여도 추적을 끊지 않는다(위로 올렸을 때만 해제)
  const onScroll = (): void => {
    const el = messagesEl.current
    if (!el) return
    stick.current = nextStick(el, lastTop.current, stick.current)
    lastTop.current = el.scrollTop
  }
  const ro = useRef<ResizeObserver>(undefined)
  useEffect(() => {
    const el = messagesEl.current
    if (!el || typeof ResizeObserver === 'undefined') return
    ro.current = new ResizeObserver(() => { if (el.clientHeight > 0) toBottom() })
    ro.current.observe(el)
    return () => ro.current?.disconnect()
  }, [])
  // 렌더 뒤 메시지 내부 높이가 변해도(펼침·마크다운·이미지 등) 따라가도록 각 항목도 관찰한다
  useEffect(() => {
    toBottom()
    for (const c of messagesEl.current?.children ?? []) ro.current?.observe(c)
  }, [items, streaming, agent.questions?.length])
  // 슬래시 명령 목록: Claude는 Agent SDK의 명령, Codex는 앱이 처리하는 명령(/clear·/compact·/model)과 스킬
  const query = slashQuery(text)
  const modes = permissionModesOf(agent.provider)
  const currentMode = agent.permissionSetting || defaultPermissionOf(agent.provider)
  const matches = useMemo(() => (query === undefined || !commands ? [] : matchCommands(commands, query)), [commands, query])
  const menuOpen = matches.length > 0 && closedFor !== text
  useEffect(() => setPick(0), [query])
  // '/'를 처음 입력할 때 SDK에서 명령 목록을 받아 둔다(실패하면 다음 입력 때 다시 시도)
  useEffect(() => {
    if (query !== undefined && !commands) void api.listCommands(agent.id).then(setCommands).catch(() => undefined)
  }, [query, commands, api, agent.id])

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
      const thumbs = isImage ? await makeThumbs(f) : undefined
      added.push({ key, name: f.name || '이미지', mime: f.type || undefined, path, data, thumb: thumbs?.thumb, full: thumbs?.full, preview: data ? `data:${f.type};base64,${data}` : undefined })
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
    const attachments = pending.map(({ name, mime, path, data, thumb, full }) => ({ name, mime, path, data, thumb, full }))
    stick.current = true
    setText('')
    setPending([])
    void api.sendMessage(agent.id, value, attachments).catch((e: Error) => notify(e.message))
  }

  return (
    <div className="chat">
      <div className="chat-head">
        <span className="agent-avatar"><Initials name={agent.name} colors={{ fg: agent.avatarFg, bg: agent.avatarBg }} /></span>
        <strong><ProviderMark provider={agent.provider} size={13} />{agent.name}</strong>
        <span className={`status ${statusView(agent.status, agent.awaiting).tone}`}>{statusView(agent.status, agent.awaiting).label}</span>
        {agent.waitUntil !== undefined && <span className="muted">재개 예정 {formatWhen(agent.waitUntil)}</span>}
        {!readOnly && !busy && agent.status !== 'idle' && <button onClick={() => void api.stopAgent(agent.id)}>대기 취소</button>}
        <span className="spacer" />
        {agent.contextPercent !== undefined && (
          <span className={`ctx-chip${agent.contextPercent >= 90 ? ' err' : agent.contextPercent >= 80 ? ' warn' : ''}`} title={ctxTip(agent.contextPercent, agent.contextMax)}>컨텍스트 {agent.contextPercent}%</span>
        )}
        {!readOnly && (
          <button className="chip mode-chip" data-pop-trigger title="권한 모드" onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setModeRect((p) => (p ? undefined : r)) }}>
            {(modes.find((p) => p.id === currentMode) ?? modes[0]).label}<Icon name="down" size={10} />
          </button>
        )}
        {modeRect && (
          <Popover anchor={modeRect} onClose={() => setModeRect(undefined)} className="mode-pop">
            {modes.map((m) => {
              const on = m.id === currentMode
              return (
                <button key={m.id} className={on ? 'opt mode-opt on' : 'opt mode-opt'} onClick={() => { setModeRect(undefined); void api.updateAgent(agent.id, { permission: m.id }).catch((e: Error) => notify(e.message)) }}>
                  <span className="mode-text"><b>{m.label}</b><span title={m.desc}>{m.desc}</span></span>
                  {on && <Icon name="check" size={13} />}
                </button>
              )
            })}
          </Popover>
        )}
      </div>
      <div className="messages" ref={messagesEl} onScroll={onScroll}>
        {items.map((i) => {
          const bubble = (
            <div key={i.id} className={`msg ${i.kind}`}>
              {i.kind === 'tool' ? (
                <ToolItem item={i} onImageLoad={toBottom} onZoom={openZoom} />
              ) : (
                <>
                  {i.kind === 'peer' && <span className="peer-from" title={i.fromProvider ? '다른 에이전트가 보낸 메시지' : 'SendMessage로 받은 메시지'}>{i.fromProvider && <ProviderMark provider={i.fromProvider} size={12} />}{i.from ?? '알 수 없음'}</span>}
                  {i.images && (
                    <span className="msg-images">
                      {i.images.map((src, k) => <img key={k} {...zoomable((s) => openZoom(s, '첨부 이미지'), zoomSrc(i.images ?? [], i.fullImages, k))} aria-label="첨부 이미지" src={src} alt="첨부 이미지" onLoad={toBottom} />)}
                    </span>
                  )}
                  {i.kind === 'assistant' || i.kind === 'peer' ? <AssistantText text={i.text} dark={dark} onImageLoad={toBottom} onZoom={openZoom} /> : i.kind === 'user' ? <SkillText text={i.text} /> : i.text}
                  {i.files && (
                    <span className="msg-files">
                      {i.files.map((n, k) => (
                        <span key={k} className="file-chip"><Icon name="file" size={11} /><span className="ellipsis">{n}</span></span>
                      ))}
                    </span>
                  )}
                </>
              )}
            </div>
          )
          // 전송 시각은 말풍선 바깥 아래에 둔다(사용자는 왼쪽, 에이전트·받은 메시지는 오른쪽)
          return i.kind === 'user' || i.kind === 'assistant' || i.kind === 'peer' ? (
            <div key={i.id} className={`msg-row ${i.kind}`}>
              {bubble}
              <time className="msg-time" title={new Date(i.ts).toLocaleString()}>{formatWhen(i.ts)}</time>
            </div>
          ) : bubble
        })}
        {streaming && <div className="msg assistant streaming"><AssistantText text={streaming} dark={dark} streaming onImageLoad={toBottom} onZoom={openZoom} /></div>}
        {!readOnly && (agent.questions ?? []).map((r) => <QuestionCard key={r.id} req={r} onAnswer={(a) => void api.answerQuestion(agent.id, r.id, a)} />)}
      </div>
      {readOnly && busy && <div className="composer-box" style={{ paddingBottom: 10 }}>{busy && <Spinner tokens={outTokens} />}</div>}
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
        {busy && <Spinner tokens={outTokens} />}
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
          <div className="composer-input">
          {typedSkill && <div ref={mirror} className="composer-mirror" aria-hidden><SkillText text={text} />{'​'}</div>}
          <textarea
            ref={area}
            className={typedSkill ? 'skilled' : undefined}
            onScroll={(e) => { if (mirror.current) mirror.current.scrollTop = e.currentTarget.scrollTop }}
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
          </div>
          {(text.trim() !== '' || pending.length > 0) && <button className="icon-btn comp-btn comp-send" title="전송 (Enter)" aria-label="전송" onClick={send}><Icon name="enter" size={18} /></button>}
          {busy && <button className="icon-btn comp-btn comp-stop" title="중단" aria-label="중단" onClick={() => void api.stopAgent(agent.id)}><Icon name="stop" size={16} /></button>}
        </div>
      </div>}
      {zoomImg && <ImageLightbox src={zoomImg.src} alt={zoomImg.alt} onClose={closeZoom} />}
    </div>
  )
}
