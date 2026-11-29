import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { mediaKind, mediaMime, parseRange, relFromMediaPath } from '../core/media'

export interface MediaServer {
  /** 미디어 주소의 앞부분(http://127.0.0.1:포트/토큰). 뒤에 /프로젝트 상대 경로를 붙인다 */
  base: string
  close(): void
}

/**
 * 파일 창의 사진·동영상·오디오를 내려 주는 로컬 HTTP 서버(127.0.0.1, 실행마다 새로 만드는 무작위 토큰 경로).
 * 커스텀 스킴은 Chromium 미디어 로더가 Range(206)를 http(s)에서만 제대로 처리해 mp4(moov가 뒤에 있는 파일)가 재생되지 않는다.
 * 경로 검사(프로젝트 안, 심볼릭 링크 포함)는 resolvePath가 맡는다. 던지면 404, 미디어 확장자가 아니면 403.
 */
export async function startMediaServer(resolvePath: (rel: string) => Promise<string>): Promise<MediaServer> {
  const token = crypto.randomBytes(16).toString('hex')
  const server = http.createServer((req, res) => {
    void serve(req, res).catch(() => {
      if (!res.headersSent) res.writeHead(404)
      res.end()
    })
  })

  async function serve(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    const prefix = `/${token}/`
    if ((req.method !== 'GET' && req.method !== 'HEAD') || !url.pathname.startsWith(prefix)) {
      res.writeHead(404).end()
      return
    }
    const rel = relFromMediaPath(url.pathname.slice(prefix.length - 1))
    if (!mediaKind(rel)) {
      res.writeHead(403).end()
      return
    }
    const abs = await resolvePath(rel)
    const size = (await fs.promises.stat(abs)).size
    const range = parseRange(req.headers.range ?? null, size)
    const base = { 'Content-Type': mediaMime(rel), 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' }
    if (range === 'invalid') {
      res.writeHead(416, { ...base, 'Content-Range': `bytes */${size}` }).end()
      return
    }
    const { start, end } = range ?? { start: 0, end: size - 1 }
    res.writeHead(range ? 206 : 200, { ...base, 'Content-Length': size === 0 ? 0 : end - start + 1, ...(range ? { 'Content-Range': `bytes ${start}-${end}/${size}` } : {}) })
    if (req.method === 'HEAD' || size === 0) {
      res.end()
      return
    }
    const stream = fs.createReadStream(abs, { start, end })
    res.on('close', () => stream.destroy())
    stream.on('error', () => res.destroy())
    stream.pipe(res)
  }

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}/${token}`, close: () => server.close() }
}
