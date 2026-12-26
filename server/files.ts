// Uploaded pictures and files. Stored in Postgres by default, or in UPLOAD_DIR on disk.
import { randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { config } from './config.ts'
import { one, rows, run } from './db.ts'
import { bad, cleanText } from './http.ts'

const IMAGE_TYPES: Record<string, (b: Buffer) => boolean> = {
  'image/jpeg': (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  'image/png': (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  'image/gif': (b) => /^GIF8[79]a/.test(b.toString('latin1', 0, 6)),
  'image/webp': (b) => b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP',
}
/** Schoolwork formats only: no programs, scripts, archives or web pages. */
const DOC_TYPES: Record<string, string> = {
  pdf: 'application/pdf',
  txt: 'text/plain',
  md: 'text/plain',
  csv: 'text/csv',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pages: 'application/vnd.apple.pages',
  key: 'application/vnd.apple.keynote',
  numbers: 'application/vnd.apple.numbers',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  mp4: 'video/mp4',
  mov: 'video/quicktime',
}

const sniffImage = (b: Buffer) => Object.entries(IMAGE_TYPES).find(([, test]) => test(b))?.[0]

/** Removes EXIF blocks, which can hold the GPS position where a photo was taken. */
export function stripJpegMetadata(b: Buffer): Buffer {
  const parts = [b.subarray(0, 2)]
  let i = 2
  while (i + 4 <= b.length && b[i] === 0xff) {
    const marker = b[i + 1]
    if (marker === 0xda) break // picture data starts here
    const size = 2 + b.readUInt16BE(i + 2)
    // APP1 = EXIF/XMP, APP13 = Photoshop/IPTC, FE = comment
    if (marker !== 0xe1 && marker !== 0xed && marker !== 0xfe) parts.push(b.subarray(i, i + size))
    i += size
  }
  parts.push(b.subarray(i))
  return Buffer.concat(parts)
}

/** Phones write the place a video was taken as text like "+37.33-122.00/". Same length, all zeros. */
export function blankVideoLocation(b: Buffer): Buffer {
  const s = b.toString('latin1')
  const out = Buffer.from(b)
  for (const m of s.matchAll(/[+-]\d{2,6}\.\d+[+-]\d{3,7}\.\d+(?:[+-]\d+(?:\.\d+)?)?(?=\/|CRS|\0)/g)) out.write(m[0].replace(/\d/g, '0'), m.index, 'latin1')
  return out
}

const pathOf = (fileId: string) => join(config.uploadDir, fileId)

interface Upload {
  purpose: 'avatar' | 'icon' | 'attachment'
  uploaderId: number
  channelId?: number
  name: string
  body: unknown
  width?: number
  height?: number
}

export async function saveFile(u: Upload) {
  if (!Buffer.isBuffer(u.body) || u.body.length === 0) throw bad('That file is empty.')
  let data = u.body
  const name = cleanText(u.name).replace(/[/\\]/g, '_').slice(-120) || 'file'
  let mime = sniffImage(data)
  if (!mime) {
    if (u.purpose !== 'attachment') throw bad('Pick a JPEG, PNG, GIF or WebP picture.')
    const ext = name.split('.').pop()!.toLowerCase()
    mime = DOC_TYPES[ext]
    if (!mime) throw bad('That file type isn’t allowed. You can share pictures, PDFs, documents, slides, spreadsheets, text, audio and video.')
  }
  if (mime === 'image/jpeg') data = stripJpegMetadata(data)
  else if (/^video\/|^audio\/mp4/.test(mime)) data = blankVideoLocation(data)
  const id = randomUUID()
  if (config.uploadDir) {
    await mkdir(config.uploadDir, { recursive: true })
    await writeFile(pathOf(id), data)
  }
  await run(
    `insert into files (id, purpose, uploader_id, channel_id, name, mime, size, width, height, data) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [id, u.purpose, u.uploaderId, u.channelId ?? null, name, mime, data.length, u.width ?? null, u.height ?? null, config.uploadDir ? null : data],
  )
  return { id, name, mime, size: data.length, width: u.width ?? null, height: u.height ?? null }
}

export async function readFileData(id: string): Promise<Buffer | undefined> {
  const r = await one<{ data: Buffer | null }>('select data from files where id = $1', [id])
  return r?.data ?? (config.uploadDir ? await readFile(pathOf(id)).catch(() => undefined) : undefined)
}

export const deleteFileRow = (id: string | null) => (id ? run('delete from files where id = $1', [id]) : 0)

/** Hourly: removes abandoned uploads, old sessions and old invites. */
export async function cleanUp() {
  await run(`delete from files where purpose = 'attachment' and message_id is null and created_at < now() - interval '1 day'`)
  await run('delete from sessions where expires_at < now()')
  await run(`delete from invites where expires_at < now() - interval '7 days'`)
  if (!config.uploadDir) return
  const names = await readdir(config.uploadDir).catch(() => [] as string[])
  const uuids = names.filter((n) => /^[0-9a-f-]{36}$/.test(n))
  const known = new Set((await rows<{ id: string }>('select id from files where id = any($1::uuid[])', [uuids])).map((r) => r.id))
  for (const n of uuids) if (!known.has(n)) await unlink(pathOf(n)).catch(() => {})
}
