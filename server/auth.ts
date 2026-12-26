import type { NextFunction, Request, Response } from 'express'
import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { one, run } from './db.ts'
import { bad, HttpError } from './http.ts'

export const COOKIE = 'hallway_session'
const SESSION_DAYS = 30

declare global {
  namespace Express {
    interface Request {
      userId: number
      sessionHash: string
      isAdmin: boolean
    }
  }
}

// ---- Passwords (scrypt, built into Node) ----

const N = 32768
const derive = (password: string, salt: Buffer, n: number) =>
  new Promise<Buffer>((resolve, reject) =>
    scrypt(password.normalize('NFKC'), salt, 32, { N: n, r: 8, p: 1, maxmem: 128 * 1024 * 1024 }, (err, key) => (err ? reject(err) : resolve(key))),
  )

export async function hashPassword(password: string) {
  const salt = randomBytes(16)
  return `scrypt$${N}$${salt.toString('base64')}$${(await derive(password, salt, N)).toString('base64')}`
}

const DUMMY = `scrypt$${N}$${randomBytes(16).toString('base64')}$${randomBytes(32).toString('base64')}`

/** Pass undefined for an unknown user: it takes as long as a real check, so usernames can't be probed by timing. */
export async function verifyPassword(password: string, stored: string | undefined) {
  const [, n, salt, key] = (stored ?? DUMMY).split('$')
  const expected = Buffer.from(key, 'base64')
  const actual = await derive(password, Buffer.from(salt, 'base64'), Number(n))
  return timingSafeEqual(actual, expected) && stored !== undefined
}

const COMMON = new Set(
  'password password1 password12 password123 passw0rd 12345678 123456789 1234567890 qwertyuiop qwerty123 qwerty12 iloveyou 11111111 00000000 abc12345 abcd1234 letmein1 football baseball basketball sunshine princess superman minecraft roblox123 fortnite pokemon1 welcome1 student1 student123 school123 trustno1 starwars whatever computer 1q2w3e4r asdfghjk zxcvbnm1 88888888 changeme'.split(
    ' ',
  ),
)

export function checkPasswordStrength(password: string, username: string) {
  if (password.length < 8) throw bad('Use at least 8 characters for your password.')
  if (password.length > 200) throw bad('That password is too long.')
  const lower = password.toLowerCase()
  if (COMMON.has(lower) || new Set(lower).size < 4) throw bad('That password is too easy to guess. Try a few random words together.')
  if (username.length >= 4 && lower.includes(username.toLowerCase())) throw bad('Don’t put your username in your password.')
}

// ---- Recovery keys: shown once, so accounts need no email address ----

const ALPHABET = 'ABCDEFGHJKMNPQRSTVWXYZ23456789'

export function newRecoveryKey() {
  let raw = ''
  while (raw.length < 20) {
    for (const b of randomBytes(32)) if (b < 240 && raw.length < 20) raw += ALPHABET[b % 30]
  }
  return raw.match(/.{5}/g)!.join('-')
}
export const hashRecoveryKey = (key: string) => sha256(key.toUpperCase().replace(/[^A-Z0-9]/g, ''))

// ---- Sessions ----

export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex')

/** A rough label such as "Safari on Mac". We don't store the IP address. */
function deviceLabel(ua = '') {
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Browser'
  const os = /iPhone|iPad/.test(ua) ? 'iOS' : /CrOS/.test(ua) ? 'Chromebook' : /Mac OS/.test(ua) ? 'Mac' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : 'unknown device'
  return `${browser} on ${os}`
}

export async function startSession(req: Request, res: Response, userId: number) {
  const token = randomBytes(32).toString('base64url')
  await run(`insert into sessions (token_hash, user_id, label, expires_at) values ($1, $2, $3, now() + make_interval(days => $4))`, [
    sha256(token),
    userId,
    deviceLabel(req.headers['user-agent']),
    SESSION_DAYS,
  ])
  res.cookie(COOKIE, token, { httpOnly: true, secure: req.secure, sameSite: 'lax', path: '/', maxAge: SESSION_DAYS * 86400_000 })
}

export function readCookie(header: string | undefined, name: string) {
  for (const part of (header ?? '').split(';')) {
    const eq = part.indexOf('=')
    if (eq > 0 && part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim()
  }
}

export async function findSession(cookieHeader: string | undefined) {
  const token = readCookie(cookieHeader, COOKIE)
  if (!token) return
  const hash = sha256(token)
  const row = await one<{ user_id: number; is_admin: boolean; stale: boolean }>(
    `select s.user_id, u.is_admin, s.last_used_at < now() - interval '1 hour' as stale
     from sessions s join users u on u.id = s.user_id
     where s.token_hash = $1 and s.expires_at > now() and u.suspended_at is null`,
    [hash],
  )
  if (!row) return
  if (row.stale) await run(`update sessions set last_used_at = now(), expires_at = now() + make_interval(days => $2) where token_hash = $1`, [hash, SESSION_DAYS])
  return { userId: row.user_id, isAdmin: row.is_admin, hash }
}

export async function requireAuth(req: Request, _res: Response, next: NextFunction) {
  const s = await findSession(req.headers.cookie)
  if (!s) throw new HttpError(401, 'Please log in.', 'signed_out')
  req.userId = s.userId
  req.isAdmin = s.isAdmin
  req.sessionHash = s.hash
  next()
}
