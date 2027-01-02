import { PROVIDER_LABEL } from '../../shared/providers'
import type { Account, Provider } from '../../shared/types'
import { nearestRanks } from '../../core/limits'
import { levelClass, secondaryUsage, shownUsage, usageProblem, usageView } from '../usage'
import { Icon, ProviderIcon } from './Icons'
import { shortUsageLabel, UsageLabel } from './UsageLabel'

/** 제공자 하나의 현재 계정 사용량: 요금제가 가진 구간마다(있는 것만) 게이지, 사용률, 초기화 시각. 제공자 아이콘·색으로 다른 제공자와 구분한다 */
export function ProviderUsage({ provider, account, now }: { provider: Provider; account: Account; now: number }) {
  const received = shownUsage(provider, account.usage)
  const secondary = secondaryUsage(provider, account.usage)
  const problem = usageProblem(account, received.length)
  const windows = problem ? [] : received
  const labels = windows.map((w) => w.label)
  const views = windows.map((w) => usageView(w.window, now, account.usageFailedAt))
  const ranks = nearestRanks(views.map((v) => v.value))
  const extraTip = problem || secondary.length === 0
    ? ''
    : '\n' + secondary.map(({ group, items }) => `${shortUsageLabel(group)}: ${items.map((w) => {
        const v = usageView(w.window, now, account.usageFailedAt)
        return `${w.label} ${v.percent || '-'}${v.reset ? ` (${v.reset})` : ''}`
      }).join(', ')}`).join('\n')
  return (
    <div className={`usage-group ${provider}`}>
      <ProviderIcon provider={provider} size={15} tint className="usage-mark" />
      <div className="usage-main">
      {/* data-rank 0: 좁은 폭(data-fit 3·4)에서도 남는다 */}
      {problem && (
        <div data-rank={0} className={`meter ${problem.kind}`} title={`${PROVIDER_LABEL[provider]} · ${problem.title}`}><Icon name="alert" size={12} />{problem.label}</div>
      )}
      {windows.map((w, i) => {
        const v = views[i]
        return (
          <div key={w.key} data-rank={ranks[i]} className={`meter${levelClass(v.value)}${v.unconfirmed ? ' unconfirmed' : ''}`} title={`${PROVIDER_LABEL[provider]} ${w.label} · ${v.updated} · 초기화 ${v.reset}${extraTip}`}>
            <UsageLabel label={w.label} all={labels} className="meter-label" />
            <span className="meter-bar"><i style={{ width: `${v.value ?? 0}%` }} /></span>
            <b className="meter-pct">{v.percent}</b>
            {v.unconfirmed && <Icon name="alert" size={11} className="usage-warn" />}
            <span className="meter-reset"><Icon name="clock" size={11} /><span className="reset-time">{v.reset}</span></span>
          </div>
        )
      })}
      </div>
    </div>
  )
}
