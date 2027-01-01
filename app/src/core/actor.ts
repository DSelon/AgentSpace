import type { Actor } from '../shared/types'

/** 에이전트가 아닌 곳(사용자, 다른 프로그램)에서 한 변경의 행위자 이름 */
export const EXTERNAL_ACTOR = '외부'
export const UNKNOWN_ACTOR = '알 수 없음'
const USER_ACTOR = '사용자'

/** 행위자 이름이 실제 에이전트인지(외부·사용자·추정 불가가 아닌지) */
export function isAgentActor(actor: string): boolean {
  return actor !== EXTERNAL_ACTOR && actor !== UNKNOWN_ACTOR && actor !== USER_ACTOR
}

/** 작업 주체 묶기용 키(에이전트 id, 없으면 이름. 서브에이전트는 그 이름까지) */
export function actorKey(a: Actor): string {
  const agent = a.agentId ?? a.agentName
  return a.sub === undefined ? agent : `${agent}\u0000${a.sub}`
}

/**
 * 같은 에이전트인지: 둘 다 id가 있으면 id로, 한쪽이라도 없으면(예전 기록) 이름으로.
 * id 없는 사용자·외부·알 수 없음 기록은, 같은 이름의 에이전트가 있어도 id 있는 쪽과 같지 않다.
 */
export function sameAgent(a: Actor, b: Actor): boolean {
  if (a.agentId !== undefined && b.agentId !== undefined) return a.agentId === b.agentId
  const oneHasId = a.agentId !== undefined || b.agentId !== undefined
  return a.agentName === b.agentName && (!oneHasId || isAgentActor(a.agentName))
}

/** 같은 작업 주체인지(서브에이전트 이름까지) */
export function sameActor(a: Actor, b: Actor): boolean {
  return a.sub === b.sub && sameAgent(a, b)
}

/** 기록에 남길 작업 주체 필드만(없는 값은 키도 두지 않는다) */
export function actorOf({ agentName, agentId, sub }: Actor): Actor {
  return { agentName, ...(agentId === undefined ? {} : { agentId }), ...(sub === undefined ? {} : { sub }) }
}

/** 화면에 쓰는 이름: 서브에이전트는 '서브 · 부모' */
export function actorLabel(a: { agentName: string; sub?: string }): string {
  return a.sub === undefined ? a.agentName : `${a.sub} · ${a.agentName}`
}

/**
 * 감시기로 감지한 파일 변경을 누가 했는지 추정한다. 도구 훅으로 잡은 변경은 이 함수를 쓰지 않는다.
 * running: 지금 실행 중인 에이전트, recent: 방금 도구를 호출한 에이전트·서브에이전트(Bash 등 훅이 대상 파일을 모르는 도구의 변경은
 * 감시기에 늦게 잡히고, 그 사이 실행이 끝났을 수 있다), runningSubs: 지금 실행 중인 서브에이전트.
 * 합집합이 1명이면 그 주체, 여럿이면 '알 수 없음'. 단, 에이전트가 서브에이전트를 기다리는 중(자기는 최근 도구 호출이 없음)이면
 * 그 에이전트는 후보에서 뺀다(서브가 한 일로 본다). 후보가 모두 한 에이전트 소속이면(서브가 여럿이거나 에이전트도 방금 도구를 썼으면)
 * 서브는 특정할 수 없어도 에이전트는 확실하므로 그 에이전트로 본다(단 서브가 후보에 있으면 가장 최근에 도구를 쓴 서브, 없으면 가장 늦게 시작한 서브). 서로 다른 에이전트가 섞이면 '알 수 없음'.
 */
export function attributeActor(running: Actor[], recent: Actor[] = []  /* 오래된 순 */, runningSubs: Actor[] = []): Actor {
  const all: Actor[] = [...running, ...recent, ...runningSubs]
  const byKey = new Map(all.map((a) => [actorKey(a), a]))
  const recentKeys = new Set(recent.map(actorKey))
  const cands = [...byKey.values()].filter((c) => c.sub !== undefined || recentKeys.has(actorKey(c)) || ![...byKey.values()].some((o) => o.sub !== undefined && sameAgent(o, c)))
  if (cands.length === 1) return cands[0]
  // id 없는 후보는 이름으로만 같아서, 하나와만 비교하면 id가 다른 둘이 섞일 수 있다
  if (cands.length > 1 && cands.every((c) => cands.every((o) => sameAgent(c, o)))) {
    // 서브가 후보에 있으면 상위 에이전트로 귀속하지 않는다. recent는 오래된 순(마지막이 가장 최근)이고 runningSubs는 시작 순(마지막이 가장 늦게 시작한, 가장 깊은 서브)이다.
    const inCands = (a: Actor): boolean => cands.some((c) => actorKey(c) === actorKey(a))
    const sub = [...recent].reverse().find((a) => a.sub !== undefined && inCands(a)) ?? [...runningSubs].reverse().find(inCands)
    if (sub) return sub
    return actorOf({ ...(cands.find((c) => c.agentId !== undefined) ?? cands[0]), sub: undefined })
  }
  return { agentName: cands.length > 1 ? UNKNOWN_ACTOR : EXTERNAL_ACTOR }
}
