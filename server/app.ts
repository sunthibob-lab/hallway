import compression from 'compression'
import express, { type NextFunction, type Request, type Response } from 'express'
import helmet from 'helmet'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { requireAuth } from './auth.ts'
import { config, production } from './config.ts'
import { pool } from './db.ts'
import { csrfGuard, HttpError, limit } from './http.ts'
import { account, publicAccount } from './routes/account.ts'
import { chat } from './routes/chat.ts'
import { files } from './routes/files.ts'
import { friends } from './routes/friends.ts'
import { moderation } from './routes/moderation.ts'
import { spaces } from './routes/spaces.ts'

export function createApp() {
  const app = express()
  app.set('trust proxy', config.trustProxy)
  app.disable('x-powered-by')

  app.get('/healthz', async (_req, res) => {
    await pool.query('select 1')
    res.json({ ok: true })
  })

  if (config.forceHttps) {
    app.use((req, res, next) => (req.secure ? next() : res.redirect(308, `https://${req.headers.host}${req.originalUrl}`)))
  }

  app.use((req, res, next) =>
    helmet({
      contentSecurityPolicy: {
        useDefaults: false,
        directives: {
          defaultSrc: ["'self'"],
          baseUri: ["'none'"],
          objectSrc: ["'none'"],
          frameAncestors: ["'none'"],
          formAction: ["'self'"],
          styleSrc: ["'self'", "'unsafe-inline'"],
          imgSrc: ["'self'", 'data:', 'blob:'],
          mediaSrc: ["'self'", 'blob:'],
          // Older Safari doesn't count WebSockets as 'self', so name them.
          connectSrc: ["'self'", `ws://${req.headers.host}`, `wss://${req.headers.host}`],
        },
      },
      strictTransportSecurity: req.secure ? { maxAge: 15552000, includeSubDomains: false } : false,
      crossOriginEmbedderPolicy: false,
      referrerPolicy: { policy: 'same-origin' },
    })(req, res, next),
  )
  app.use((_req, res, next) => {
    res.set('Permissions-Policy', 'camera=(self), microphone=(self), display-capture=(self), fullscreen=(self), autoplay=(self), geolocation=(), payment=(), usb=()')
    next()
  })
  app.use(compression())

  const api = express.Router()
  api.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store')
    next()
  })
  api.use(csrfGuard)
  const json = express.json({ limit: '64kb' })
  // Uploads send raw bytes and read the body themselves, after their permission check.
  api.use((req, res, next) => (/\/(files|avatar|icon)$/.test(req.path) ? next() : json(req, res, next)))
  api.use(publicAccount)
  api.use(requireAuth)
  api.use((req, _res, next) => {
    limit('api', req.userId, 300, 60, 'You’re doing that too fast. Wait a moment.')
    next()
  })
  api.use(account, files, friends, chat, spaces, moderation)
  api.use(() => {
    throw new HttpError(404, 'Not found.')
  })
  app.use('/api', api)

  const web = join(process.cwd(), 'dist/client')
  if (existsSync(web)) {
    app.use('/assets', express.static(join(web, 'assets'), { immutable: true, maxAge: '1y', fallthrough: false }))
    app.use(express.static(web, { index: false }))
    app.get('/{*path}', (_req, res) => {
      res.set('Cache-Control', 'no-cache').sendFile(join(web, 'index.html'))
    })
  } else if (production) console.warn('dist/client is missing. Run "npm run build" first.')

  app.use((err: any, req: Request, res: Response, _next: NextFunction) => {
    if (res.headersSent) return void res.end()
    if (err instanceof HttpError) return void res.status(err.status).json({ error: err.message, code: err.code })
    if (err?.type === 'entity.too.large') return void res.status(413).json({ error: `That file is too big. The limit is ${/files$/.test(req.path) ? config.maxUploadMb : 2} MB.` })
    if (err?.status >= 400 && err?.status < 500) return void res.status(err.status).json({ error: 'That request wasn’t understood.' })
    console.error(`${req.method} ${req.path} failed:`, err)
    res.status(500).json({ error: 'Something went wrong on our side. Please try again.' })
  })
  return app
}
