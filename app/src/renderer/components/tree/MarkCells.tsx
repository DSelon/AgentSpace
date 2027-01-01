import { actorKey, actorLabel, EXTERNAL_ACTOR, sameActor, sameAgent } from '../../../core/actor'
import { promptSender } from '../../../core/promptSender'
import type { Actor, AgentMeta, FileMark } from '../../../shared/types'
import { avatarLook } from '../../avatar'
import { formatAgo, formatWhen } from '../../format'
import type { LastEntry } from '../../treeMarks'
import { Icon } from '../Icons'
import { Initials } from '../Initials'
import { Tip, type TipLine } from '../Tooltip'

/** 한 행에 겹쳐 보여줄 초상화 최대 개수 */
const STACK_MAX = 3

/** 왼쪽 '작업' 칸: 작업 중(깜빡임) + 마지막 작업 위치(정적). 같은 에이전트는 한 번만 표시 */
export function WorkCell({ rel, workers, lasts: here, agents }: { rel: string; workers: Actor[]; lasts: LastEntry[]; agents: AgentMeta[] }) {
  const lasts = here.filter((e) => !workers.some((w) => sameActor(w, e)))
  const all = [
    ...workers.map((w) => <span key={actorKey(w)} className="worker-avatar working"><Initials name={w.sub ?? w.agentName} colorOf={w} /></span>),
    ...lasts.map((e) => <span key={actorKey(e)} className="worker-avatar last"><Initials name={e.sub ?? e.agentName} colorOf={e} /></span>)
  ]
  // 여럿이면 왼쪽으로 일부 겹쳐 쌓는다(겹침은 CSS .avatar-stack). 최대 STACK_MAX개, 넘으면 마지막 칸을 '+개수'로
  const shown = all.length > STACK_MAX ? all.slice(0, STACK_MAX - 1) : all
  const avatars = all.length === 0 ? null : (
    <span className="avatar-stack">
      {shown}
      {all.length > STACK_MAX && <span className="worker-avatar more">+{all.length - STACK_MAX + 1}</span>}
    </span>
  )
  const tip: TipLine[] = [
    ...workers.map((w) => ({ title: actorLabel(w), provider: avatarLook(agents, w).provider, sub: '작업 중' })),
    ...lasts.map((e) => ({ title: actorLabel(e), provider: avatarLook(agents, e).provider, sub: `마지막 작업 · ${formatWhen(e.at)}${e.rel === rel ? '' : ` · ${e.rel}`}` }))
  ]
  return <Tip className="tree-left" lines={tip}>{avatars}</Tip>
}

/** 오른쪽 '수정' 칸: 마지막 수정 시각과 수정자(파일·폴더 공통) */
export function LastCell({ mark, now, agents }: { mark: FileMark | undefined; now: number; agents: AgentMeta[] }) {
  const hasLast = mark?.lastBy !== undefined && mark.lastAt !== undefined
  const last: Actor | undefined = hasLast ? { agentName: mark.lastBy!, agentId: mark.lastById, sub: mark.lastSub } : undefined
  return (
    <Tip
      className="tree-right"
      lines={last ? [{ title: last.agentName === EXTERNAL_ACTOR ? '에이전트 밖에서 수정됨' : actorLabel(last), provider: last.agentName === EXTERNAL_ACTOR ? undefined : avatarLook(agents, last).provider, sub: `수정 · ${formatWhen(mark!.lastAt!)}` }] : []}
    >
      {last && (
        <>
          <span className="ago">{formatAgo(mark!.lastAt!, now)}</span>
          {last.agentName === EXTERNAL_ACTOR ? (
            <span className="worker-avatar solid user"><Icon name="user" size={12} /></span>
          ) : (
            (() => {
              // 에이전트가 지워졌으면 흐린 기본색(gone). 서브에이전트만 목록(이번 실행)에서 지워졌으면 부모 색을 살짝 흐리게(sub-gone)
              const owners = agents.filter((a) => sameAgent({ agentName: a.name, agentId: a.id }, last))
              const subGone = last.sub !== undefined && !owners.some((a) => a.subagents.some((s) => promptSender(s, '서브에이전트') === last.sub))
              const state = owners.length === 0 ? ' gone' : subGone ? ' sub-gone' : ''
              return (
                <span className={`worker-avatar solid${state}`}>
                  <Initials name={last.sub ?? last.agentName} colorOf={last} />
                </span>
              )
            })()
          )}
        </>
      )}
    </Tip>
  )
}
