import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { cliFiles } from './cliFiles'

it('agy 기록은 홈 후보 중 가장 최근 것을 읽고, 미리보기의 전체 파일은 tool-results만 읽는다', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-files-'))
  const write = (file: string, text: string, age = 0) => {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, text)
    fs.utimesSync(file, new Date(), new Date(Date.now() - age))
  }
  const log = (home: string, name: string) => path.join(root, home, '.gemini', 'antigravity-cli', 'brain', 'conv', '.system_generated', 'logs', name)
  write(log('old', 'transcript_full.jsonl'), 'old', 60_000)
  write(log('new', 'transcript.jsonl'), 'new')
  const files = cliFiles(() => ['old', 'new', 'none'].map((h) => path.join(root, h)))
  expect(files.agyLog('conv')).toBe('new')
  expect(files.agyLog('missing')).toBeUndefined()

  const saved = path.join(root, 'tool-results', 'a.txt')
  write(saved, 'FULL')
  const preview = (file: string) => `<persisted-output>\nOutput too large (31KB). Full output saved to: ${file}\n\nPreview (first 2KB):\n`
  expect(files.savedOutput(preview(saved))).toBe('FULL')
  expect(files.savedOutput(preview(log('new', 'transcript.jsonl')))).toBeUndefined()
  fs.rmSync(root, { recursive: true, force: true })
})
