import type { Attachment } from '../../../shared/types'
import { api } from './api'

async function draw(file: Blob, fit: (w: number, h: number) => { sx: number; sy: number; sw: number; sh: number; w: number; h: number }, type: string, quality: number) {
  const url = URL.createObjectURL(file)
  try {
    const img = new Image()
    img.src = url
    await img.decode()
    const box = fit(img.naturalWidth, img.naturalHeight)
    const canvas = document.createElement('canvas')
    canvas.width = box.w
    canvas.height = box.h
    canvas.getContext('2d')!.drawImage(img, box.sx, box.sy, box.sw, box.sh, 0, 0, box.w, box.h)
    const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, type, quality))
    if (!blob) throw new Error()
    return { blob, width: box.w, height: box.h }
  } catch {
    throw new Error('That picture couldn’t be opened. Try a JPEG or PNG.')
  } finally {
    URL.revokeObjectURL(url)
  }
}

/** A square picture for profiles and spaces. */
export const squarePicture = async (file: File) =>
  (
    await draw(
      file,
      (w, h) => {
        const s = Math.min(w, h)
        return { sx: (w - s) / 2, sy: (h - s) / 2, sw: s, sh: s, w: Math.min(s, 256), h: Math.min(s, 256) }
      },
      'image/jpeg',
      0.86,
    )
  ).blob

/**
 * Redraws photos at a sensible size before upload. That is faster on school Wi-Fi, and the redrawn
 * copy no longer contains the hidden location that phones save in photos.
 */
export async function uploadFile(channelId: number, file: File, maxMb: number): Promise<Attachment> {
  let body: Blob = file
  let size = ''
  if (/^image\/(jpeg|png|webp|heic|heif)$/.test(file.type)) {
    const keepPng = file.type === 'image/png' && file.size < 1.5e6
    const pic = await draw(
      file,
      (w, h) => {
        const k = Math.min(1, 1920 / Math.max(w, h))
        return { sx: 0, sy: 0, sw: w, sh: h, w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)) }
      },
      keepPng ? 'image/png' : 'image/jpeg',
      0.85,
    )
    body = pic.blob
    size = `&w=${pic.width}&h=${pic.height}`
  } else if (file.type === 'image/gif') {
    const img = new Image()
    const url = URL.createObjectURL(file)
    img.src = url
    await img.decode().catch(() => {})
    URL.revokeObjectURL(url)
    if (img.naturalWidth) size = `&w=${img.naturalWidth}&h=${img.naturalHeight}`
  }
  if (body.size > maxMb * 1048576) throw new Error(`${file.name} is too big. The limit is ${maxMb} MB.`)
  // Always raw bytes, so the server never mistakes a file for a normal request.
  return api.post<Attachment>(`/channels/${channelId}/files?name=${encodeURIComponent(file.name)}${size}`, new Blob([body], { type: 'application/octet-stream' }))
}
