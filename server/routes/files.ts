import express, { Router } from 'express'
import { z } from 'zod'
import { assertCanPost, channelAccess, isStaff } from '../access.ts'
import { config } from '../config.ts'
import { one } from '../db.ts'
import { readFileData, saveFile } from '../files.ts'
import { forbidden, limit, notFound, param, parse } from '../http.ts'

/** Reads the raw request body. The browser sends the file itself, not a form. */
export const imageBody = express.raw({ type: () => true, limit: '2mb' })
const fileBody = express.raw({ type: () => true, limit: `${config.maxUploadMb}mb` })

export const files = Router()

files.post('/channels/:id/files', async (req, _res, next) => {
  // Check permission before accepting megabytes of data.
  if (!config.uploads) throw forbidden('File sharing is turned off here.')
  limit('upload', req.userId, 20, 300, 'You’re sharing files too quickly. Wait a moment.')
  const access = await channelAccess(req.userId, param(req, 'id'))
  await assertCanPost(req.userId, access)
  if (access.spaceId !== null && !access.perms.upload && !isStaff(access.role)) throw forbidden('Only moderators can share files in this space.')
  const today = await one<{ bytes: number }>(`select coalesce(sum(size), 0)::bigint as bytes from files where uploader_id = $1 and created_at > now() - interval '1 day'`, [req.userId])
  if (today!.bytes > config.uploadMbPerDay * 1048576) throw forbidden('You’ve shared a lot of files today. Try again tomorrow.')
  next()
}, fileBody, async (req, res) => {
  const q = parse(z.object({ name: z.string().max(300), w: z.coerce.number().int().positive().max(20000).optional(), h: z.coerce.number().int().positive().max(20000).optional() }), req.query)
  res.status(201).json(await saveFile({ purpose: 'attachment', uploaderId: req.userId, channelId: param(req, 'id'), name: q.name, body: req.body, width: q.w, height: q.h }))
})

files.get('/files/:id', async (req, res) => {
  const fileId = z.uuid().safeParse(req.params.id)
  const f = fileId.success ? await one('select id, purpose, uploader_id, channel_id, message_id, name, mime from files where id = $1', [fileId.data]) : undefined
  if (!f) throw notFound()
  if (f.purpose === 'attachment') {
    await channelAccess(req.userId, f.channel_id)
    if (f.message_id === null && f.uploader_id !== req.userId) throw notFound()
  }
  const data = await readFileData(f.id)
  if (!data) throw notFound()
  const inline = /^(image|audio|video)\//.test(f.mime) && req.query.download === undefined
  res.set({
    'Content-Type': f.mime,
    'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(f.name)}`,
    'Cache-Control': 'private, max-age=31536000, immutable',
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'X-Content-Type-Options': 'nosniff',
  })
  sendRange(req.headers.range, data, res)
})

/** Safari only plays audio and video from servers that answer range requests. */
function sendRange(range: string | undefined, data: Buffer, res: express.Response) {
  res.set('Accept-Ranges', 'bytes')
  const m = /^bytes=(\d*)-(\d*)$/.exec(range ?? '')
  if (!m || (!m[1] && !m[2])) return void res.end(data)
  const start = m[1] ? Number(m[1]) : Math.max(0, data.length - Number(m[2]))
  const end = m[1] && m[2] ? Math.min(Number(m[2]), data.length - 1) : data.length - 1
  if (start > end) return void res.status(416).set('Content-Range', `bytes */${data.length}`).end()
  res.status(206).set('Content-Range', `bytes ${start}-${end}/${data.length}`).end(data.subarray(start, end + 1))
}
