/** 주어진 id 순서로 목록을 정렬한다. 목록에 없는 항목은 원래 순서대로 뒤에 둔다. */
export function applyOrder<T extends { id: string }>(items: readonly T[], ids: readonly string[]): T[] {
  const byId = new Map(items.map((i) => [i.id, i]))
  const next = ids.flatMap((id) => byId.get(id) ?? [])
  for (const i of items) if (!ids.includes(i.id)) next.push(i)
  return next
}

/**
 * 목록을 주어진 순서로 정렬한다(프로젝트 경로용). 목록에 없는 값과 중복은 무시하고, 순서에 빠진 항목은 원래 순서대로 뒤에 보존한다.
 */
export function orderStrings(list: readonly string[], order: readonly string[]): string[] {
  const have = new Set(list)
  const next = [...new Set(order)].filter((x) => have.has(x))
  const placed = new Set(next)
  for (const x of list) if (!placed.has(x)) next.push(x)
  return next
}

/** 끌고 있는 id를 y 좌표에 맞는 자리로 옮긴 순서. mids는 id별 행 중앙 y. 자신보다 중앙이 위에 있는 행 수가 새 위치다. */
export function dragOrder(ids: readonly string[], dragId: string, mids: ReadonlyMap<string, number>, y: number): string[] {
  const others = ids.filter((x) => x !== dragId)
  const target = others.filter((o) => {
    const m = mids.get(o)
    return m !== undefined && y > m
  }).length
  return [...others.slice(0, target), dragId, ...others.slice(target)]
}
