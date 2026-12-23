import { actorKey, actorLabel, EXTERNAL_ACTOR } from '../../../core/actor'
import { promptSender } from '../../../core/promptSender'
import type { Actor, AgentMeta, FileMark, Provider } from '../../../shared/types'
import { formatAgo, formatWhen } from '../../format'
import type { LastEntry } from '../../treeMarks'
import { Icon } from '../Icons'
import { Initials } from '../Initials'
import { Tip, type TipLine } from '../Tooltip'

/** 한 행에 겹쳐 보여줄 초상화 최대 개수 */
const STACK_MAX = 3

/** 에이전트 이름의 제공자(서브에이전트는 부모 이름으로 찾는다). 지워진 에이전트는 모른다 */
const providerOf = (agents: AgentMeta[], name: string | undefined): Provider | undefined => agents.find((a) => a.name === name)?.provider

/** 왼쪽 '작업' 칸: 작업 중(깜빡임) + 마지막 작업 위치(정적). 같은 에이전트는 한 번만 표시 */
export function WorkCell({ rel, workers, lasts: here, agents }: { rel: string; workers: Actor[]; lasts: LastEntry[]; agents: AgentMeta[] }) {
  const lasts = here.filter((e) => !workers.some((w) => actorKey(w) === actorKey(e)))
  const all = [
    ...workers.map((w) => <span key={actorKey(w)} className="worker-avatar working"><Initials name={w.sub ?? w.agentName} colorOf={w.agentName} /></span>),
    ...lasts.map((e) => <span key={actorKey(e)} className="worker-avatar last"><Initials name={e.sub ?? e.agentName} colorOf={e.agentName} /></span>)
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
    ...workers.map((w) => ({ title: actorLabel(w), provider: providerOf(agents, w.agentName), sub: '작업 중' })),
    ...lasts.map((e) => ({ title: actorLabel(e), provider: providerOf(agents, e.agentName), sub: `마지막 작업 · ${formatWhen(e.at)}${e.rel === rel ? '' : ` · ${e.rel}`}` }))
  ]
  return <Tip className="tree-left" lines={tip}>{avatars}</Tip>
}

/** 오른쪽 '수정' 칸: 마지막 수정 시각과 수정자(파일·폴더 공통) */
export function LastCell({ mark, now, agents }: { mark: FileMark | undefined; now: number; agents: AgentMeta[] }) {
  const hasLast = mark?.lastBy !== undefined && mark.lastAt !== undefined
  return (
    <Tip
      className="tree-right"
      lines={hasLast ? [{ title: mark.lastBy === EXTERNAL_ACTOR ? '에이전트 밖에서 수정됨' : actorLabel({ agentName: mark.lastBy!, sub: mark.lastSub }), provider: mark.lastBy === EXTERNAL_ACTOR ? undefined : providerOf(agents, mark.lastBy), sub: `수정 · ${formatWhen(mark.lastAt!)}` }] : []}
    >
      {hasLast && (
        <>
          <span className="ago">{formatAgo(mark.lastAt!, now)}</span>
          {mark.lastBy === EXTERNAL_ACTOR ? (
            <span className="worker-avatar solid"><Icon name="user" size={12} /></span>
          ) : (
            (() => {
              // 서브에이전트는 목록(이번 실행)에 아직 있어야 '있음'. 끝나서 지워졌으면 저장된 이름·부모로만 표시(흐리게)
              const found = agents.some((a) => a.name === mark.lastBy && (mark.lastSub === undefined || a.subagents.some((s) => promptSender(s, '서브에이전트') === mark.lastSub)))
              return (
                <span className={found ? 'worker-avatar solid' : 'worker-avatar solid gone'}>
                  <Initials name={mark.lastSub ?? mark.lastBy!} colorOf={mark.lastBy} />
                </span>
              )
            })()
          )}
        </>
      )}
    </Tip>
  )
}
