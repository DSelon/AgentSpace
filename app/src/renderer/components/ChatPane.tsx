import { useCallback, useEffect, useRef, useState } from 'react'
import { defaultPermissionOf, permissionModesOf } from '../../shared/providers'
import type { AgentMeta } from '../../shared/types'
import { nextStick } from '../chatScroll'
import { statusView } from '../format'
import { ctxTip } from '../toolPhase'
import { ApprovalCard } from './chat/ApprovalCard'
import { Composer } from './chat/Composer'
import { MessageItem } from './chat/MessageItem'
import { AssistantText } from './chat/MessageText'
import { QuestionCard } from './chat/QuestionCard'
import { Spinner } from './chat/Spinner'
import { useConversation } from './chat/useConversation'
import { useDialogs } from './Dialogs'
import { Icon } from './Icons'
import { ImageLightbox } from './ImageLightbox'
import { Initials, ProviderMark } from './Initials'
import { Popover } from './Popover'

/** 에이전트·서브에이전트의 대화 창. readOnly: 서브에이전트 대화처럼 보기만 하는 창(중단·입력 없음) */
export function ChatPane({ agent, readOnly = false, dark }: { agent: AgentMeta; readOnly?: boolean; dark: boolean }) {
  const api = window.api
  const { notify } = useDialogs()
  const [modeRect, setModeRect] = useState<DOMRect>() // 권한 모드 드롭다운 기준 위치(열려 있을 때만)
  const messagesEl = useRef<HTMLDivElement>(null)
  const stick = useRef(true) // 맨 아래를 보고 있을 때만 새 내용을 따라간다
  const lastTop = useRef(0)
  const busy = agent.status === 'running'
  const { items, streaming, outTokens } = useConversation(agent.id, busy, () => { stick.current = true })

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
  const modes = permissionModesOf(agent.provider)
  const currentMode = agent.permissionSetting || defaultPermissionOf(agent.provider)

  return (
    <div className="chat">
      <div className="chat-head">
        <span className="agent-avatar"><Initials name={agent.name} colors={{ fg: agent.avatarFg, bg: agent.avatarBg }} /></span>
        <strong><ProviderMark provider={agent.provider} size={13} />{agent.name}</strong>
        <span className={`status ${statusView(agent.status, agent.awaiting).tone}`}>{statusView(agent.status, agent.awaiting).label}</span>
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
        {items.map((i) => <MessageItem key={i.id} item={i} dark={dark} onImageLoad={toBottom} onZoom={openZoom} />)}
        {streaming && <div className="msg assistant streaming"><AssistantText text={streaming} dark={dark} streaming onImageLoad={toBottom} onZoom={openZoom} /></div>}
        {!readOnly && (agent.questions ?? []).map((r) => <QuestionCard key={r.id} req={r} onAnswer={(a) => void api.answerQuestion(agent.id, r.id, a)} />)}
      </div>
      {readOnly && busy && <div className="composer-box" style={{ paddingBottom: 10 }}>{busy && <Spinner tokens={outTokens} />}</div>}
      {!readOnly && (
        <Composer agentId={agent.id} busy={busy} onSend={() => { stick.current = true }}>
          {(agent.approvals ?? []).map((r) => <ApprovalCard key={r.id} req={r} onAnswer={(d) => void api.answerApproval(agent.id, r.id, d)} />)}
          {busy && <Spinner tokens={outTokens} />}
        </Composer>
      )}
      {zoomImg && <ImageLightbox src={zoomImg.src} alt={zoomImg.alt} onClose={closeZoom} />}
    </div>
  )
}
