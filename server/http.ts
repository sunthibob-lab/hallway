import type { NextFunction, Request, Response } from 'express'
import { z } from 'zod'
import { config } from './config.ts'

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
    public code?: string,
  ) {
    super(message)
  }
}

export const bad = (msg: string, code?: string) => new HttpError(400, msg, code)
export const forbidden = (msg = 'You don’t have permission to do that.') => new HttpError(403, msg)
export const notFound = (msg = 'Not found.') => new HttpError(404, msg)

export function parse<S extends z.ZodType>(schema: S, value: unknown): z.infer<S> {
  const res = schema.safeParse(value ?? {})
  if (res.success) return res.data
  const issue = res.error.issues[0]
  // Messages we wrote ourselves read well alone; built-in ones need the field name.
  const field = issue?.path.join('.')
  throw bad(issue ? (/^(Invalid|Too|Unrecognized|Expected)/.test(issue.message) && field ? `${field}: ${issue.message}` : issue.message) : 'Invalid request.')
}

export const id = z.coerce.number().int().positive()
export const param = (req: Request, name: string) => {
  const res = id.safeParse(req.params[name])
  if (!res.success) throw notFound()
  return res.data
}

/** Text that people see: trims, removes control and direction-override characters. */
export const cleanText = (s: string) => s.replace(/[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '').trim()
export const text = (min: number, max: number, label: string) =>
  z
    .string()
    .transform(cleanText)
    .refine((s) => s.length >= min, min === 1 ? `${label} can’t be empty.` : `${label} needs at least ${min} characters.`)
    .refine((s) => s.length <= max, `${label} can be at most ${max} characters.`)

// ---- Rate limits: a refilling allowance per key, kept in memory ----

interface Bucket {
  tokens: number
  at: number
  perMs: number
  max: number
}
const buckets = new Map<string, Bucket>()

export function allow(name: string, key: string | number, max: number, perSeconds: number): boolean {
  max *= config.rateLimitScale
  const now = Date.now()
  const k = `${name}:${key}`
  let b = buckets.get(k)
  if (!b) buckets.set(k, (b = { tokens: max, at: now, perMs: max / (perSeconds * 1000), max }))
  b.tokens = Math.min(b.max, b.tokens + (now - b.at) * b.perMs)
  b.at = now
  if (b.tokens < 1) return false
  b.tokens -= 1
  return true
}

export function limit(name: string, key: string | number, max: number, perSeconds: number, msg = 'Slow down a little and try again in a moment.') {
  if (!allow(name, key, max, perSeconds)) throw new HttpError(429, msg, 'rate_limited')
}

setInterval(() => {
  const now = Date.now()
  for (const [k, b] of buckets) if (b.tokens + (now - b.at) * b.perMs >= b.max) buckets.delete(k)
}, 60_000).unref()

// ---- Cross-site request protection ----

/** True when a request comes from our own pages (or from a tool that sends no Origin header). */
export function sameOrigin(origin: string | undefined, host: string | undefined): boolean {
  if (!origin) return true
  try {
    return new URL(origin).host === host
  } catch {
    return false
  }
}

export function csrfGuard(req: Request, _res: Response, next: NextFunction) {
  if (req.method === 'GET' || req.method === 'HEAD') return next()
  if (!sameOrigin(req.headers.origin, req.headers.host) || req.headers['sec-fetch-site'] === 'cross-site') {
    throw forbidden('This request came from another website.')
  }
  next()
}
