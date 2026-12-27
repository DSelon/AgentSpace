import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { startMediaServer, type MediaServer } from './mediaServer'

describe('mediaServer', () => {
  let dir: string
  let server: MediaServer
  const data = Buffer.from('0123456789'.repeat(10))

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentspace-media-'))
    fs.writeFileSync(path.join(dir, 'a.mp4'), data)
    fs.writeFileSync(path.join(dir, 'a.txt'), 'x')
    server = await startMediaServer(async (rel) => {
      const abs = path.join(dir, rel)
      if (!fs.statSync(abs, { throwIfNoEntry: false })?.isFile()) throw new Error('없음')
      return abs
    })
  })
  afterAll(() => {
    server.close()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('Range 요청에 206과 Content-Range로 답한다(mp4 재생에 필요)', async () => {
    const r = await fetch(`${server.base}/a.mp4`, { headers: { Range: 'bytes=90-' } })
    expect(r.status).toBe(206)
    expect(r.headers.get('content-range')).toBe('bytes 90-99/100')
    expect(r.headers.get('content-length')).toBe('10')
    expect(Buffer.from(await r.arrayBuffer()).toString()).toBe('0123456789')
  })

  it('Range가 없으면 200과 전체, 범위를 벗어나면 416', async () => {
    const all = await fetch(`${server.base}/a.mp4`)
    expect(all.status).toBe(200)
    expect(all.headers.get('accept-ranges')).toBe('bytes')
    expect((await all.arrayBuffer()).byteLength).toBe(100)
    const bad = await fetch(`${server.base}/a.mp4`, { headers: { Range: 'bytes=500-' } })
    expect(bad.status).toBe(416)
    await bad.arrayBuffer()
  })

  it('미디어가 아니면 403, 없는 파일은 404, 토큰이 틀리면 404', async () => {
    expect((await fetch(`${server.base}/a.txt`)).status).toBe(403)
    expect((await fetch(`${server.base}/none.mp4`)).status).toBe(404)
    expect((await fetch(`${server.base.replace(/[^/]+$/, 'wrong')}/a.mp4`)).status).toBe(404)
  })
})
