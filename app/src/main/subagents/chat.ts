import { randomUUID } from 'node:crypto'
import { sentBody } from '../../core/toolDetail'
import type { ChatItem, Provider } from '../../shared/types'
import type { SubNotify } from './roster'

const MAX_SUB_ITEMS = 500

/** 서브 대화 한 줄의 추가 정보. echo: 받는 쪽 사본이 돌아오면 한 번만 보이도록 본문을 기억한다. sender: peer를 보낸 AI(없으면 그 서브를 띄운 쪽) */
export interface SubItemExtra {
  tool?: string
  input?: unknown
  from?: string
  echo?: boolean
  callId?: string
  sender?: Provider
}

/**
 * 서브에이전트 대화(런타임 전용, 서브에이전트 id별). 저장하지 않으며 새 실행/삭제 때 부모 목록과 함께 지운다.
 * 호출자에게 보낸 답변 줄과 전송 카드의 짝짓기도 여기서 한다
 */
export class SubChats {
  private lists = new Map<string, ChatItem[]>()
  /** 서브에이전트 id -> 그 서브를 띄운 에이전트의 제공자(말풍선 보낸 쪽 아이콘). 서브와 상위는 같은 제공자다 */
  private providers = new Map<string, Provider>()
  /** 서브에이전트 id -> 도구 호출(SendMessage·Agent)로 이미 말풍선을 만든 메시지 본문. 같은 메시지가 수신 쪽 origin.peer로 또 돌아오면 한 번만 보인다 */
  private echoes = new Map<string, string[]>()
  /** 마지막 지시 뒤에 보고를 이미 전달한 Claude 내장 서브(handback_report와 답변, 두 경로 중 하나만). 새 지시·메시지를 받으면 풀린다 */
  readonly reported = new Set<string>()
  /** 서브에이전트 id -> 마지막에 쓴 답(뒤에 도구·메시지가 없을 때). 전송 카드와 겹쳐 줄을 넣지 않아도 남는다 */
  private finals = new Map<string, string>()
  /** 답변 줄 하나를 이미 대신한 전송 카드(카드 하나는 답 하나만) */
  private absorbed = new WeakSet<ChatItem>()

  constructor(private notify: SubNotify) {}

  /** 서브에이전트 대화. 서브에이전트가 아니거나 대화가 없으면 undefined */
  items(id: string): ChatItem[] | undefined {
    return this.lists.get(id)
  }

  finalAnswer(id: string): string | undefined {
    return this.finals.get(id)
  }

  setSender(id: string, provider: Provider): void {
    this.providers.set(id, provider)
  }

  /** 지워진 서브의 대화와 그에 딸린 기억 */
  forget(id: string): void {
    this.lists.delete(id)
    this.finals.delete(id)
    this.reported.delete(id)
    this.providers.delete(id)
    this.echoes.delete(id)
  }

  /** 서브에이전트 id의 대화에 한 줄을 넣어 알린다 */
  add(id: string, kind: ChatItem['kind'], text: string, { tool, input, from, echo = false, callId, sender }: SubItemExtra = {}): void {
    const list = this.lists.get(id) ?? []
    if (kind === 'assistant') this.finals.set(id, text)
    else this.finals.delete(id)
    if (kind === 'assistant' && this.alreadySent(id, list, text)) return
    const fromProvider = kind === 'peer' && from !== undefined ? (sender ?? this.providers.get(id)) : undefined
    const item: ChatItem = { id: randomUUID(), ts: Date.now(), kind, text, tool, input, from, ...(fromProvider ? { fromProvider } : {}), ...(callId ? { callId } : {}) }
    if (kind === 'peer') this.reported.delete(id) // 새 지시·메시지를 받았으니 다음 완료는 새 보고다
    if (echo) this.echoes.set(id, [...(this.echoes.get(id) ?? []), text.trim()].slice(-20))
    list.push(item)
    if (list.length > MAX_SUB_ITEMS) list.splice(0, list.length - MAX_SUB_ITEMS)
    this.lists.set(id, list)
    this.notify.push({ type: 'item', agentId: id, item })
    if (kind === 'tool') this.absorbAnswer(id, item)
  }

  /** 호출 id가 같은 도구 카드의 내용을 바꾼다 */
  updateCard(id: string | undefined, callId: string, text: string, tool: string, input: unknown): void {
    const item = id ? this.lists.get(id)?.find((i) => i.callId === callId) : undefined
    if (!id || !item) return
    Object.assign(item, { text, tool, input })
    this.notify.push({ type: 'itemUpdate', agentId: id, item: { ...item } })
    this.absorbAnswer(id, item) // 본문이 뒤늦게 채워진 전송 카드
  }

  /** 첫 줄(처음 넣은 지시)의 글을 바꾼다 */
  setInstruction(id: string, text: string): void {
    const item = this.lists.get(id)?.[0]
    if (item?.kind !== 'peer') return
    item.text = text
    this.notify.push({ type: 'itemUpdate', agentId: id, item: { ...item } })
  }

  /** peer가 방금 도구 호출로 만든 말풍선의 되돌아온 사본이면 true(한 번만 소비한다) */
  takeEcho(id: string | undefined, text: string): boolean {
    const seen = id ? this.echoes.get(id) : undefined
    const at = seen?.indexOf(text.trim()) ?? -1
    if (!seen || at < 0) return false
    seen.splice(at, 1)
    return true
  }

  /** 대화의 마지막 줄이 같은 본문의 peer이면 true */
  endsWithPeer(id: string | undefined, text: string): boolean {
    const last = id ? this.lists.get(id)?.at(-1) : undefined
    return last?.kind === 'peer' && last.text === text
  }

  /**
   * 호출자에게 보낸 답변은 전송 카드로만 보인다(펼치면 전문). 카드와 답변은 어느 쪽이 먼저 와도 같은 턴 안에서만 짝짓고, 남는 것은 카드다.
   * 턴은 호출자(첫 지시를 보낸 쪽)의 메시지로 나뉜다. 하위 서브의 보고 같은 다른 메시지는 턴을 나누지 않는다.
   */
  private turnStarts(list: ChatItem[]): number[] {
    const caller = list.find((i) => i.kind === 'peer')?.from
    return [0, ...list.flatMap((i, at) => (at > 0 && i.kind === 'peer' && i.from === caller ? [at] : []))]
  }

  /** 답변이 왔는데 이번 턴의 전송 카드가 이미 같은 글이면 true. 카드를 다시 알려 화면의 스트리밍 임시 말풍선을 지운다(같은 id라 줄은 늘지 않는다) */
  private alreadySent(id: string, list: ChatItem[], text: string): boolean {
    const card = list.slice(this.turnStarts(list).at(-1)).find((i) => i.kind === 'tool' && !this.absorbed.has(i) && sentBody(i.tool, i.input)?.trim() === text.trim())
    if (!card) return false
    this.absorbed.add(card)
    this.notify.push({ type: 'item', agentId: id, item: card })
    return true
  }

  /** 전송 카드가 들어왔거나 본문이 채워짐: 같은 턴의 같은 답변 줄을 지운다 */
  private absorbAnswer(id: string, card: ChatItem): void {
    const body = sentBody(card.tool, card.input)?.trim()
    const list = this.lists.get(id)
    if (!body || !list || this.absorbed.has(card)) return
    const starts = this.turnStarts(list)
    const turn = starts.findLastIndex((at) => at <= list.indexOf(card))
    const answers = (n: number): ChatItem[] => list.slice(starts[n], starts[n + 1]).filter((i) => i.kind === 'assistant')
    // 기록에서 읽는 자동 보고 카드는 다음 지시 뒤에 올 수 있다: 이번 턴에 답이 아직 없으면 지난 턴의 마지막 답이다
    const own = answers(turn)
    const candidates = own.length === 0 && turn > 0 && card.callId?.includes('#send') ? answers(turn - 1).slice(-1) : own
    const answer = candidates.findLast((i) => i.text.trim() === body)
    if (!answer) return
    list.splice(list.indexOf(answer), 1)
    this.absorbed.add(card)
    this.notify.push({ type: 'itemRemove', agentId: id, id: answer.id })
  }
}
