import type { IceConfig, PublicConfig } from '../shared/types.ts'
import { createHmac, randomBytes } from 'node:crypto'

try {
  process.loadEnvFile('.env')
} catch {
  // No .env file: settings come from the real environment.
}

const env = process.env
const bool = (v: string | undefined, fallback: boolean) => (v ? /^(1|true|yes|on)$/i.test(v.trim()) : fallback)
const num = (v: string | undefined, fallback: number) => {
  const n = Number(v)
  return v && Number.isFinite(n) ? n : fallback
}
const list = (v: string | undefined) =>
  (v ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)

export const production = env.NODE_ENV === 'production'

export const config = {
  port: num(env.PORT, production ? 3000 : 3001),
  databaseUrl: env.DATABASE_URL || 'postgres://hallway:hallway@localhost:5432/hallway',
  /** "true" checks the certificate, "no-verify" encrypts without checking it. */
  databaseSsl: env.DATABASE_SSL === 'no-verify' ? { rejectUnauthorized: false } : bool(env.DATABASE_SSL, false),
  trustProxy: num(env.TRUST_PROXY, production ? 1 : 0),
  forceHttps: bool(env.FORCE_HTTPS, false),
  adminUsername: (env.ADMIN_USERNAME ?? '').trim().toLowerCase(),
  signupsOpen: bool(env.ALLOW_SIGNUPS, true),
  signupCode: (env.SIGNUP_CODE ?? '').trim(),
  minAge: Math.max(13, num(env.MIN_AGE, 13)),
  uploads: bool(env.ALLOW_UPLOADS, true),
  maxUploadMb: num(env.MAX_UPLOAD_MB, 8),
  uploadMbPerDay: num(env.MAX_UPLOAD_MB_PER_DAY, 200),
  uploadDir: (env.UPLOAD_DIR ?? '').trim(),
  screenShare: bool(env.ALLOW_SCREEN_SHARE, true),
  publicSpaces: bool(env.ALLOW_PUBLIC_SPACES, true),
  maxCallSize: Math.min(12, num(env.MAX_CALL_SIZE, 8)),
  ringSeconds: num(env.RING_SECONDS, 40),
  // Multiplies every rate limit. Only meant for automated tests.
  rateLimitScale: num(env.RATE_LIMIT_SCALE, 1),
  stunUrls: env.STUN_URLS === undefined ? ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] : list(env.STUN_URLS),
  turnUrls: list(env.TURN_URLS),
  turnSecret: env.TURN_SECRET ?? '',
  turnUsername: env.TURN_USERNAME ?? '',
  turnPassword: env.TURN_PASSWORD ?? '',
  forceRelay: bool(env.FORCE_TURN_RELAY, false),
}

export const publicConfig = (): PublicConfig => ({
  signupsOpen: config.signupsOpen,
  signupCodeRequired: config.signupCode !== '',
  uploads: config.uploads,
  maxUploadMb: config.maxUploadMb,
  screenShare: config.screenShare,
  publicSpaces: config.publicSpaces,
  maxCallSize: config.maxCallSize,
  minAge: config.minAge,
})

/** STUN/TURN servers for a browser. With TURN_SECRET the login is temporary (coturn "use-auth-secret"). */
export function iceConfig(): IceConfig {
  const iceServers: IceConfig['iceServers'] = []
  if (config.stunUrls.length) iceServers.push({ urls: config.stunUrls })
  const hasTurn = config.turnUrls.length > 0
  if (hasTurn) {
    if (config.turnSecret) {
      const username = `${Math.floor(Date.now() / 1000) + 12 * 3600}:${randomBytes(6).toString('hex')}`
      const credential = createHmac('sha1', config.turnSecret).update(username).digest('base64')
      iceServers.push({ urls: config.turnUrls, username, credential })
    } else {
      iceServers.push({ urls: config.turnUrls, username: config.turnUsername, credential: config.turnPassword })
    }
  }
  return { iceServers, hasTurn, forceRelay: config.forceRelay && hasTurn }
}
