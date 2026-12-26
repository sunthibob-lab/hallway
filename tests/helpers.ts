import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import pg from 'pg'
import { io, type Socket } from 'socket.io-client'
import type { ClientEvents, ServerEvents } from '../shared/types.ts'

export const TEST_DB = process.env.TEST_DATABASE_URL ?? 'postgres://hallway:hallway@localhost:5432/hallway_test'

/** Empties the test database and starts a real server on it. */
export async function startServer(port: number, env: Record<string, string> = {}) {
  const db = new pg.Client(TEST_DB)
  await db.connect()
  await db.query('drop schema public cascade; create schema public')
  await db.end()
  const built = env.NODE_ENV === 'production'
  if (built && !existsSync('dist/server/index.js')) throw new Error('Run "npm run build" first')
  const child: ChildProcess = spawn(process.execPath, built ? ['dist/server/index.js'] : ['--import', 'tsx', 'server/index.ts'], {
    env: { ...process.env, DATABASE_URL: TEST_DB, PORT: String(port), TRUST_PROXY: '0', STUN_URLS: '', ...env },
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  await new Promise<void>((resolve, reject) => {
    child.stdout!.on('data', (d) => String(d).includes('is running') && resolve())
    child.on('exit', (code) => reject(new Error(`Server stopped (${code})`)))
  })
  return { url: `http://localhost:${port}`, stop: () => new Promise((r) => (child.removeAllListeners('exit'), child.on('exit', r), child.kill('SIGTERM'))) }
}

export class Client {
  cookie = ''
  id = 0
  recoveryKey = ''
  socket!: Socket<ServerEvents, ClientEvents>
  events: { name: string; data: any }[] = []
  constructor(
    public url: string,
    public name: string,
  ) {}

  async req(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    const raw = Buffer.isBuffer(body)
    const res = await fetch(`${this.url}/api${path}`, {
      method,
      headers: { ...(body !== undefined ? { 'Content-Type': raw ? 'application/octet-stream' : 'application/json' } : {}), Cookie: this.cookie, ...headers },
      body: body === undefined ? undefined : raw ? new Uint8Array(body as Buffer) : JSON.stringify(body),
    })
    const set = res.headers.getSetCookie().find((c) => c.startsWith('hallway_session'))
    if (set) this.cookie = set.split(';')[0]
    const type = res.headers.get('content-type') ?? ''
    return { status: res.status, headers: res.headers, body: type.includes('json') ? ((await res.json()) as any) : Buffer.from(await res.arrayBuffer()) }
  }
  /** Like req, but fails unless the request succeeds. */
  async ok(method: string, path: string, body?: unknown) {
    const r = await this.req(method, path, body)
    if (r.status >= 400) throw new Error(`${this.name} ${method} ${path} → ${r.status} ${JSON.stringify(r.body)}`)
    return r.body as any
  }

  static async signUp(url: string, name: string, password = 'purple giraffe lamp') {
    const c = new Client(url, name)
    c.recoveryKey = (await c.ok('POST', '/register', { username: name, displayName: name[0].toUpperCase() + name.slice(1), password, birthYear: 2010, birthMonth: 1 })).recoveryKey
    c.id = (await c.ok('GET', '/bootstrap')).me.id
    return c
  }

  connect() {
    this.socket = io(this.url, { extraHeaders: { Cookie: this.cookie }, transports: ['websocket'], forceNew: true })
    this.socket.onAny((name, data) => this.events.push({ name, data }))
    return new Promise<void>((resolve, reject) => {
      this.socket.once('ready', () => resolve())
      this.socket.once('connect_error', reject)
    })
  }

  /** Waits for an event, including one that already arrived since the last clear(). */
  async waitFor(name: keyof ServerEvents, match: (d: any) => boolean = () => true, ms = 3000) {
    const end = Date.now() + ms
    while (Date.now() < end) {
      const e = this.events.find((x) => x.name === name && match(x.data))
      if (e) return e.data
      await sleep(15)
    }
    throw new Error(`${this.name} never received "${name}"`)
  }
  saw = (name: keyof ServerEvents, match: (d: any) => boolean = () => true) => this.events.some((x) => x.name === name && match(x.data))
  clear() {
    this.events = []
  }
  join(channelId: number, opts: { camera?: boolean; ring?: boolean } = {}) {
    return new Promise<any>((resolve) => this.socket.emit('call:join', { channelId, camera: opts.camera ?? false, muted: false, ring: opts.ring ?? true }, resolve as any))
  }
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
export const befriend = async (a: Client, b: Client) => {
  await a.ok('POST', '/friends', { username: b.name })
  await b.ok('POST', `/friends/${a.id}/accept`)
}
