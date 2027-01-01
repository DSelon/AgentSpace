/** 입력창이 '/명령'을 입력하는 중이면 그 접두어(슬래시 제외), 아니면 undefined */
export function slashQuery(text: string): string | undefined {
  const m = /^\/(\S*)$/.exec(text)
  return m ? m[1] : undefined
}

/** 글 맨 앞의 스킬 문구(예 `/work`)와 나머지. 슬래시 뒤 이름이 공백·끝으로 끝날 때만 스킬로 본다(경로 `/usr/bin`은 아님) */
export function splitSkill(text: string): { skill: string; rest: string } {
  const m = /^\/[\w][\w:-]*(?=\s|$)/.exec(text)
  return m ? { skill: m[0], rest: text.slice(m[0].length) } : { skill: '', rest: text }
}

/** 접두어로 시작하는 명령을 앞에, 이름에 포함하는 명령을 뒤에 */
export function matchCommands<T extends { name: string }>(list: T[], q: string): T[] {
  const lower = q.toLowerCase()
  const starts = list.filter((c) => c.name.toLowerCase().startsWith(lower))
  const rest = list.filter((c) => !c.name.toLowerCase().startsWith(lower) && c.name.toLowerCase().includes(lower))
  return [...starts, ...rest]
}
