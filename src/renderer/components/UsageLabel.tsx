/** 긴 모델 묶음 이름의 짧은 표기(전체 이름은 툴팁에 남는다) */
export const shortUsageLabel = (label: string): string => label.replace(/ and /g, '·').replace(/^Codex (\D+?) \d+(?:\.\d+)* /, '$1 ')

/**
 * 사용량 구간 이름. 칸 폭은 같은 줄 이름들의 가장 긴 낱말(공백으로 나눈 것)에 맞추고(보이지 않는 사본을 겹쳐 둔다),
 * 그보다 긴 이름('Sonnet 주간')은 공백에서 두 줄로 줄바꿈한다. 왼쪽 정렬이라 이름 칸 뒤의 게이지·값은 구간마다 같은 위치에서 시작한다.
 */
export function UsageLabel({ label, all, className }: { label: string; all: string[]; className: string }) {
  const words = [...new Set(all.flatMap((l) => shortUsageLabel(l).split(' ')))]
  return (
    <span className={`usage-label ${className}`} title={label}>
      <span className="usage-label-text">{shortUsageLabel(label)}</span>
      {words.map((w) => <span key={w} className="usage-label-ghost" aria-hidden>{w}</span>)}
    </span>
  )
}
