// The live connection to each browser: who is online, which rooms they hear, typing.
import type { Server as HttpServer } from 'node:http'
import { Server, type Socket } from 'socket.io'
import type { ClientEvents, Presence, PresenceInfo, ServerEvents, StatusPref } from '../shared/types.ts'
import { assertCanPost, channelAccess, settingsOf, visibleChannelIds } from './access.ts'
import { findSession } from './auth.ts'
import { registerCallEvents, userDisconnected } from './calls.ts'
import { one, rows, run } from './db.ts'
import { allow, id, parse, sameOrigin } from './http.ts'
import { friendIds, friendState, getMe, usersById } from './store.ts'
import { z } from 'zod'

export interface SocketData {
  userId: number
  sessionHash: string
  idle: boolean
}
export type AppSocket = Socket<ClientEvents, ServerEvents, Record<string, never>, SocketData>

export const io = new Server<ClientEvents, ServerEvents, Record<string, never>, SocketData>({
  serveClient: false,
  pingInterval: 20_000,
  pingTimeout: 15_000,
  maxHttpBufferSize: 100_000,
  allowRequest: (req, cb) => cb(null, sameOrigin(req.headers.origin, req.headers.host)),
})

export const toUser = (userId: number) => io.to(`user:${userId}`)
export const toChannel = (channelId: number) => io.to(`channel:${channelId}`)
export const toSpace = (spaceId: number) => io.to(`space:${spaceId}`)
const socketsOf = (userId: number) => [...(io.of('/').adapter.rooms.get(`user:${userId}`) ?? [])].map((sid) => io.of('/').sockets.get(sid) as AppSocket).filter(Boolean)

/** Puts a person's open tabs in exactly the rooms they may hear. Call after any membership or role change. */
export async function syncRooms(userId: number) {
  const sockets = socketsOf(userId)
  if (!sockets.length) return
  const wanted = await roomsFor(userId)
  for (const s of sockets) {
    for (const room of s.rooms) if (room !== s.id && !wanted.has(room)) s.leave(room)
    s.join([...wanted])
  }
}

async function roomsFor(userId: number) {
  const [channels, spaces] = await Promise.all([visibleChannelIds(userId), rows<{ id: number }>('select space_id as id from space_members where user_id = $1', [userId])])
  return new Set([`user:${userId}`, ...channels.map((c) => `channel:${c}`), ...spaces.map((s) => `space:${s.id}`)])
}

// ---- Presence ----

const prefs = new Map<number, StatusPref>()

function currentStatus(userId: number): Presence {
  const sockets = socketsOf(userId)
  const pref = prefs.get(userId) ?? 'online'
  if (!sockets.length || pref === 'invisible') return 'offline'
  if (pref === 'dnd') return 'dnd'
  return sockets.every((s) => s.data.idle) ? 'idle' : 'online'
}

/** Pass the viewer, so people who blocked them simply look offline. */
export async function presenceOf(ids: number[], viewer: number | null): Promise<Record<number, PresenceInfo>> {
  const out: Record<number, PresenceInfo> = {}
  if (!ids.length) return out
  const list = await rows<{ id: number; at: string | null; hidden: boolean }>(
    `select id, exists (select 1 from blocks where blocker_id = users.id and blocked_id = $2) as hidden, case when coalesce((settings->>'showLastActive')::boolean, true) and status_pref <> 'invisible' then last_active_at end as at from users where id = any($1)`,
    [ids, viewer],
  )
  for (const r of list) out[r.id] = r.hidden ? { status: 'offline', lastActive: null } : { status: currentStatus(r.id), lastActive: r.at }
  return out
}

const lastSent = new Map<number, Presence>()

export async function broadcastPresence(userId: number, force = false) {
  const status = currentStatus(userId)
  if (!force && lastSent.get(userId) === status) return
  lastSent.set(userId, status)
  if (status === 'offline') lastSent.delete(userId)
  const info = (await presenceOf([userId], null))[userId]
  if (!info) return
  const [friends, blocked, places] = await Promise.all([
    friendIds(userId),
    rows<{ room: string }>(`select 'user:' || blocked_id as room from blocks where blocker_id = $1`, [userId]),
    rows<{ room: string }>(
      `select 'space:' || space_id as room from space_members where user_id = $1
       union all select 'channel:' || channel_id from channel_members where user_id = $1`,
      [userId],
    ),
  ])
  io.to([`user:${userId}`, ...friends.map((f) => `user:${f}`), ...places.map((p) => p.room)]).except(blocked.map((b) => b.room)).emit('presence', { userId, ...info })
}

export async function setStatusPref(userId: number, pref: StatusPref) {
  prefs.set(userId, pref)
  await broadcastPresence(userId, true)
}

// ---- Helpers for the REST routes ----

/** Tells every tab of these people that their friends, requests or blocks changed. */
export async function sendFriends(userId: number, note?: { kind: 'request' | 'accepted'; userId: number }) {
  const state = await friendState(userId)
  const ids = [...state.friends, ...state.incoming, ...state.outgoing, ...state.blocked]
  toUser(userId).emit('friends', { state, users: await usersById(ids), presence: await presenceOf(state.friends, userId), note })
}

export async function sendMe(userId: number) {
  toUser(userId).emit('me', await getMe(userId))
}

export async function broadcastUser(userId: number) {
  const [user] = await usersById([userId])
  if (!user) return
  const friends = await friendIds(userId)
  const mine = [...(await roomsFor(userId))]
  io.to([...mine, ...friends.map((f) => `user:${f}`)]).emit('user:update', user)
}

/** Closes live connections: for one session, or for all of a person's sessions except one. */
export function endSockets(userId: number, reason: string, which: { only?: string; except?: string } = {}) {
  for (const s of socketsOf(userId)) {
    if (which.only && s.data.sessionHash !== which.only) continue
    if (which.except && s.data.sessionHash === which.except) continue
    s.emit('session:ended', { reason })
    s.disconnect(true)
  }
}

// ---- Connections ----

/** Wraps an event handler so bad input or a failed check never crashes the server. */
export const safely =
  <A extends unknown[]>(fn: (...args: A) => unknown) =>
  (...args: A) => {
    Promise.resolve()
      .then(() => fn(...args))
      .catch((err) => {
        if (!(err instanceof Error) || !('status' in err)) console.error('Live event failed:', err)
      })
  }

export function startRealtime(server: HttpServer) {
  io.attach(server)
  io.use(async (socket, next) => {
    try {
      const s = await findSession(socket.handshake.headers.cookie)
      if (!s) return next(new Error('signed_out'))
      socket.data = { userId: s.userId, sessionHash: s.hash, idle: false }
      const me = await one<{ status_pref: StatusPref }>('select status_pref from users where id = $1', [s.userId])
      prefs.set(s.userId, me!.status_pref)
      next()
    } catch (err) {
      next(err as Error)
    }
  })

  io.on('connection', async (socket: AppSocket) => {
    const { userId } = socket.data

    // Handlers first: events can arrive while the rooms are still loading.
    socket.on(
      'typing',
      safely(async (e) => {
        const { channelId } = parse(z.object({ channelId: id }), e)
        if (!allow('typing', userId, 20, 20)) return
        const access = await channelAccess(userId, channelId)
        await assertCanPost(userId, access)
        if ((await settingsOf(userId)).showTyping) socket.to(`channel:${channelId}`).except(`user:${userId}`).emit('typing', { channelId, userId })
      }),
    )
    socket.on(
      'idle',
      safely(async (idle) => {
        socket.data.idle = idle === true
        await broadcastPresence(userId)
      }),
    )
    socket.on('latency', (ack) => typeof ack === 'function' && ack())
    registerCallEvents(socket)

    socket.on(
      'disconnect',
      safely(async () => {
        userDisconnected(socket)
        await run('update users set last_active_at = now() where id = $1', [userId])
        // A page reload reconnects within a moment: don't flash "offline" to everyone.
        setTimeout(() => broadcastPresence(userId).catch(() => {}), 4000).unref()
      }),
    )

    try {
      socket.join([...(await roomsFor(userId))])
      socket.emit('ready')
      await run('update users set last_active_at = now() where id = $1', [userId])
      await broadcastPresence(userId)
    } catch (err) {
      console.error('Could not set up a live connection:', err)
      socket.disconnect(true)
    }
  })
}
