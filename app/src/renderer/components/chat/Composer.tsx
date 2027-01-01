import { useEffect, useMemo, useRef, useState, type ClipboardEvent, type DragEvent, type ReactNode } from 'react'
import type { CommandInfo } from '../../../shared/types'
import { matchCommands, slashQuery, splitSkill } from '../../composerText'
import { useDialogs } from '../Dialogs'
import { Icon } from '../Icons'
import { toPending, type Pending } from './attachFile'
import { SkillText } from './MessageText'

/** 대화 창 아래 입력 영역: 메시지 입력칸, 첨부(고르기·끌어놓기·붙여넣기), 슬래시 명령 메뉴, 전송·중단. children은 입력칸 위에 보인다(승인 카드, 실행 중 표시) */
export function Composer({ agentId, busy, onSend, children }: { agentId: string; busy: boolean; onSend(): void; children: ReactNode }) {
  const api = window.api
  const { notify } = useDialogs()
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
  const [closedFor, setClosedFor] = useState<string>() // Esc로 닫은 입력값(그 값이 바뀌면 다시 열린다)
  const fileInput = useRef<HTMLInputElement>(null)
  // 슬래시 명령 목록: Claude는 Agent SDK의 명령, Codex는 앱이 처리하는 명령(/clear·/compact·/model)과 스킬
  const query = slashQuery(text)
  const matches = useMemo(() => (query === undefined || !commands ? [] : matchCommands(commands, query)), [commands, query])
  const menuOpen = matches.length > 0 && closedFor !== text
  useEffect(() => setPick(0), [query])
  // '/'를 처음 입력할 때 SDK에서 명령 목록을 받아 둔다(실패하면 다음 입력 때 다시 시도)
  useEffect(() => {
    if (query !== undefined && !commands) void api.listCommands(agentId).then(setCommands).catch(() => undefined)
  }, [query, commands, api, agentId])

  const choose = (c: CommandInfo): void => {
    setText(`/${c.name} `)
    setClosedFor(undefined)
  }

  const addFiles = async (files: File[]): Promise<void> => {
    const added: Pending[] = []
    for (const f of files) {
      const path = api.pathForFile(f) || undefined
      if (path && pending.some((p) => p.path === path)) continue
      const p = await toPending(f, (reason) => void notify(reason))
      if (p) added.push(p)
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
    onSend()
    setText('')
    setPending([])
    void api.sendMessage(agentId, value, attachments).catch((e: Error) => notify(e.message))
  }

  return (
    <div className={dragging ? 'composer-box drop' : 'composer-box'} onDragOver={(e) => { e.preventDefault(); setDragging(true) }} onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragging(false) }} onDrop={onDrop}>
      {children}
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
        {busy && <button className="icon-btn comp-btn comp-stop" title="중단" aria-label="중단" onClick={() => void api.stopAgent(agentId)}><Icon name="stop" size={16} /></button>}
      </div>
    </div>
  )
}
