import fs from 'node:fs'
import path from 'node:path'

/** 셸로 부른 다른 AI의 출력을 해석할 때 읽는 파일 */
export interface CliFiles {
  /** agy 대화 기록(없으면 undefined) */
  agyLog(conversationId: string): string | undefined
  /** 긴 도구 결과를 Claude Code가 파일에 두고 미리보기만 준 것이면 그 전체 */
  savedOutput(text: string): string | undefined
}

function read(file: string): string | undefined {
  try {
    return fs.readFileSync(file, 'utf-8')
  } catch {
    return undefined
  }
}

/** homes: agy가 기록을 두었을 수 있는 홈 폴더들(agy 에이전트의 셸은 USERPROFILE이 계정 폴더다) */
export function cliFiles(homes: () => string[]): CliFiles {
  return {
    agyLog(conversationId) {
      // 계정 전환이 기록을 복사해 두므로 가장 최근에 쓴 것을 고른다
      const found = homes().flatMap((home) => {
        const logs = path.join(home, '.gemini', 'antigravity-cli', 'brain', conversationId, '.system_generated', 'logs')
        const file = [path.join(logs, 'transcript_full.jsonl'), path.join(logs, 'transcript.jsonl')].find((f) => fs.existsSync(f))
        return file ? [{ file, at: fs.statSync(file).mtimeMs }] : []
      })
      const newest = found.sort((a, b) => b.at - a.at)[0]
      return newest && read(newest.file)
    },
    savedOutput(text) {
      const file = /^<persisted-output>\n[^\n]*Full output saved to: ([^\n]*[\\/]tool-results[\\/][^\\/\n]+\.txt)\n/.exec(text)?.[1]
      return file ? read(file) : undefined
    }
  }
}
