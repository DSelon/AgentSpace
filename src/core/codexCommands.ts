import type { CommandInfo } from '../shared/types'

/** 앱이 직접 처리하는 Codex 슬래시 명령. Codex CLI의 /compact·/model·/clear에 해당하는 것만 둔다 */
export const CODEX_BUILTIN_COMMANDS: CommandInfo[] = [
  { name: 'clear', description: '대화 내역을 비우고 새 대화를 시작합니다', argumentHint: '' },
  { name: 'compact', description: '대화를 요약해 컨텍스트를 줄입니다', argumentHint: '' },
  { name: 'model', description: '다음 턴부터 쓸 모델을 바꿉니다', argumentHint: '<모델 id>' }
]

const BUILTIN_NAMES = new Set(CODEX_BUILTIN_COMMANDS.map((c) => c.name))
export const isBuiltinCommand = (name: string): boolean => BUILTIN_NAMES.has(name)

/** '/이름 인자' 형태면 이름과 인자(없으면 빈 문자열), 아니면 undefined */
export function parseSlash(text: string): { name: string; arg: string } | undefined {
  const m = /^\/([^\s/]+)(?:\s+([\s\S]*))?$/.exec(text.trim())
  return m ? { name: m[1], arg: (m[2] ?? '').trim() } : undefined
}

/** Codex skills/list 결과(앱이 쓰는 부분) */
export interface CodexSkill {
  name: string
  description: string
  path: string
}

/** 슬래시 메뉴 목록: 내장 명령 뒤에 사용할 수 있는 스킬(이름이 내장 명령과 같으면 내장 명령이 우선) */
export function codexCommandList(skills: readonly CodexSkill[]): CommandInfo[] {
  const extra = skills.filter((s) => !BUILTIN_NAMES.has(s.name)).map((s) => ({ name: s.name, description: s.description.split('\n')[0], argumentHint: '' }))
  return [...CODEX_BUILTIN_COMMANDS, ...extra]
}
