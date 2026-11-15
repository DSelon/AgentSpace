export interface FoldRange {
  /** 접기 표시가 붙는 줄(0부터) */
  start: number
  /** 짝이 되는 닫는 괄호가 있는 줄. start+1 ~ end 줄이 접히고, 닫는 줄의 내용은 시작 줄 끝에 이어 붙는다. */
  end: number
}

/** 접힌 구간(시작 줄 ~ 닫는 줄)을 건너뛰고 화면에 보이는 줄 번호(0부터) 목록. 접힌 시작 줄은 닫는 줄 내용을 이어서 '{ ⋯ }'로 보인다. */
export function visibleLines(count: number, folds: Map<number, FoldRange>, folded: Set<number>): number[] {
  const out: number[] = []
  for (let i = 0; i < count; i++) {
    out.push(i)
    const fold = folds.get(i)
    if (fold && folded.has(i)) i = fold.end // 닫는 줄은 시작 줄 뒤에 붙여 한 줄로 그리므로 건너뛴다
  }
  return out
}
