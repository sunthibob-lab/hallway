// Voice and video calls. Audio and video travel directly between browsers (WebRTC);
// the server only tracks who is in which call and passes connection details along.
import { randomBytes } from 'node:crypto'
import { z } from 'zod'
import { ROLE_RANK, type CallState, type ChannelKind, type SignalData } from '../shared/types.ts'
import { assertCanCall, channelAccess, isStaff, spaceRole, type Access } from './access.ts'
import { config, iceConfig } from './config.ts'
import { rows } from './db.ts'
import { allow, HttpError, id, parse } from './http.ts'
import { postSystemMessage } from './messages.ts'
import { io, safely, toChannel, toUser, type AppSocket } from './realtime.ts'
import { usersById } from './store.ts'

interface Participant {
  userId: number
  socketId: string
  sid: string
  muted: boolean
  camera: boolean
  screen: boolean
  canVideo: boolean
  /** Set while the person's live connection is down; they are removed when it fires. */
  awayTimer: NodeJS.Timeout | null
}

interface Call {
  channelId: number
  kind: ChannelKind
  spaceId: number | null
  startedAt: number
  startedBy: number
  participants: Map<number, Participant>
  ringing: Map<number, NodeJS.Timeout>
  answered: boolean
}

const RECONNECT_GRACE_MS = 15_000
const calls = new Map<number, Call>()
/** Each person is in at most one call. */
const inCall = new Map<number, number>()

const stateOf = (c: Call): CallState => ({
  channelId: c.channelId,
  startedAt: new Date(c.startedAt).toISOString(),
  startedBy: c.startedBy,
  participants: [...c.participants.values()].map(({ userId, sid, muted, camera, screen, awayTimer }) => ({ userId, sid, muted, camera, screen, away: awayTimer !== null })),
  ringing: [...c.ringing.keys()],
})

export const callsIn = (channelIds: number[]): CallState[] => channelIds.flatMap((c) => (calls.has(c) ? [stateOf(calls.get(c)!)] : []))

const publish = (c: Call) => toChannel(c.channelId).emit('call:state', stateOf(c))

function stopRinging(c: Call, userId: number) {
  const timer = c.ringing.get(userId)
  if (!timer) return false
  clearTimeout(timer)
  c.ringing.delete(userId)
  toUser(userId).emit('call:ring-stop', { channelId: c.channelId })
  return true
}

function endCall(c: Call, reason: 'ended' | 'declined' | 'no-answer') {
  if (calls.get(c.channelId) !== c) return
  calls.delete(c.channelId)
  for (const u of [...c.ringing.keys()]) stopRinging(c, u)
  for (const p of c.participants.values()) {
    if (p.awayTimer) clearTimeout(p.awayTimer)
    inCall.delete(p.userId)
  }
  toChannel(c.channelId).emit('call:end', { channelId: c.channelId, reason })
  if (c.kind !== 'voice') {
    postSystemMessage(c.channelId, c.startedBy, 'call', { seconds: Math.round((Date.now() - c.startedAt) / 1000), missed: !c.answered }).catch((err) =>
      console.error('Could not save the call record:', err),
    )
  }
}

/** A one-to-one call is over as soon as one side is gone. Others last until the room is empty. */
function settle(c: Call, reason: 'ended' | 'declined' | 'no-answer') {
  const left = c.participants.size
  if (left === 0 || (c.kind === 'dm' && left === 1 && c.ringing.size === 0)) endCall(c, reason)
  else publish(c)
}

export function removeFromCall(userId: number, opts: { channelId?: number; spaceId?: number; notify?: 'moved' | 'kicked' | 'lost' } = {}) {
  const channelId = inCall.get(userId)
  const c = channelId === undefined ? undefined : calls.get(channelId)
  if (!c || (opts.channelId !== undefined && c.channelId !== opts.channelId) || (opts.spaceId !== undefined && c.spaceId !== opts.spaceId)) return
  const p = c.participants.get(userId)!
  if (p.awayTimer) clearTimeout(p.awayTimer)
  c.participants.delete(userId)
  inCall.delete(userId)
  if (opts.notify) io.to(p.socketId).emit('call:removed', { channelId: c.channelId, reason: opts.notify })
  // If the caller hangs up before anyone answers, stop the ringing.
  if (c.participants.size === 0) for (const u of [...c.ringing.keys()]) stopRinging(c, u)
  settle(c, 'ended')
}

/** After a block, kick or leave: stops this person's phone from ringing for a conversation too. */
export function cancelRing(userId: number, channelId: number) {
  const c = calls.get(channelId)
  if (c && stopRinging(c, userId)) settle(c, 'ended')
}

export function closeCall(channelId: number) {
  const c = calls.get(channelId)
  if (c) endCall(c, 'ended')
}

export function userDisconnected(socket: AppSocket) {
  const { userId } = socket.data
  const c = calls.get(inCall.get(userId) ?? -1)
  const p = c?.participants.get(userId)
  if (!c || !p || p.socketId !== socket.id) return
  // Audio keeps flowing between browsers during a short drop, so give the person time to come back.
  p.awayTimer = setTimeout(() => removeFromCall(userId), RECONNECT_GRACE_MS)
  publish(c)
}

async function ringOthers(c: Call, access: Access, from: number, video: boolean) {
  const targets = await rows<{ user_id: number }>(
    `select user_id from channel_members where channel_id = $1 and user_id <> $2
     and not exists (select 1 from blocks where (blocker_id = user_id and blocked_id = $2) or (blocker_id = $2 and blocked_id = user_id))`,
    [access.id, from],
  )
  const [caller] = await usersById([from])
  for (const { user_id } of targets) {
    if (c.participants.has(user_id)) continue
    c.ringing.set(
      user_id,
      setTimeout(() => {
        stopRinging(c, user_id)
        settle(c, 'no-answer')
      }, config.ringSeconds * 1000),
    )
    toUser(user_id).emit('call:ring', { channelId: c.channelId, from: caller, video })
  }
}

const updateSchema = z.object({ muted: z.boolean().optional(), camera: z.boolean().optional(), screen: z.boolean().optional() })
const signalSchema = z.object({
  to: id,
  toSid: z.string().max(40),
  data: z.discriminatedUnion('type', [
    z.object({ type: z.enum(['offer', 'answer']), sdp: z.string().max(60_000) }),
    z.object({ type: z.literal('ice'), candidate: z.any() }),
    z.object({ type: z.literal('restart') }),
    z.object({ type: z.literal('want-video'), want: z.boolean() }),
  ]),
})

export function registerCallEvents(socket: AppSocket) {
  const { userId } = socket.data
  /** The call this exact tab is in. */
  const mine = () => {
    const c = calls.get(inCall.get(userId) ?? -1)
    const me = c?.participants.get(userId)
    return c && me && me.socketId === socket.id ? { c, me } : undefined
  }

  socket.on('call:join', async (e, ack) => {
    if (typeof ack !== 'function') return
    try {
      const input = parse(z.object({ channelId: id, camera: z.boolean(), muted: z.boolean(), ring: z.boolean() }), e)
      if (!allow('call-join', userId, 15, 120)) throw new HttpError(429, 'Too many call attempts. Wait a moment and try again.')
      const access = await channelAccess(userId, input.channelId)
      await assertCanCall(userId, access)
      const canVideo = access.kind !== 'voice' || access.perms.video || isStaff(access.role)
      if (!socket.connected) return

      const existing = calls.get(input.channelId)
      if (existing && !existing.participants.has(userId) && existing.participants.size >= config.maxCallSize) {
        throw new HttpError(409, `This call is full (${config.maxCallSize} people).`)
      }
      const oldChannel = inCall.get(userId)
      if (oldChannel !== undefined) {
        const old = calls.get(oldChannel)!.participants.get(userId)!
        const otherTab = old.socketId !== socket.id
        // Rejoining the same 1:1 call must not hang it up for the other person.
        if (oldChannel === input.channelId) {
          if (old.awayTimer) clearTimeout(old.awayTimer)
          if (otherTab) io.to(old.socketId).emit('call:removed', { channelId: oldChannel, reason: 'moved' })
        } else removeFromCall(userId, { notify: otherTab ? 'moved' : undefined })
      }

      let c = calls.get(input.channelId)
      const isNew = !c
      if (!c) {
        c = { channelId: input.channelId, kind: access.kind, spaceId: access.spaceId, startedAt: Date.now(), startedBy: userId, participants: new Map(), ringing: new Map(), answered: false }
        calls.set(input.channelId, c)
      }
      stopRinging(c, userId)
      const sid = randomBytes(8).toString('hex')
      c.participants.set(userId, { userId, socketId: socket.id, sid, muted: input.muted, camera: input.camera && canVideo, screen: false, canVideo, awayTimer: null })
      inCall.set(userId, input.channelId)
      if (c.participants.size > 1 && !c.answered) {
        c.answered = true
        c.startedAt = Date.now() // talk time, not ring time
      }
      if (isNew && input.ring && access.kind !== 'voice' && allow('ring', userId, 8, 300)) await ringOthers(c, access, userId, input.camera)
      publish(c)
      ack({ ok: true, data: { call: stateOf(c), sid, ice: iceConfig() } })
    } catch (err) {
      if (!(err instanceof HttpError)) console.error('Joining a call failed:', err)
      ack({ ok: false, error: err instanceof HttpError ? err.message : 'Something went wrong while joining the call.' })
    }
  })

  socket.on('call:resume', (e, ack) => {
    if (typeof ack !== 'function') return
    const c = calls.get(Number(e?.channelId))
    const p = c?.participants.get(userId)
    if (!c || !p || p.sid !== e.sid) return ack({ ok: false, error: 'This call has ended.' })
    if (p.awayTimer) clearTimeout(p.awayTimer)
    p.awayTimer = null
    p.socketId = socket.id
    publish(c)
    ack({ ok: true, data: { call: stateOf(c) } })
  })

  socket.on('call:leave', () => {
    if (mine()) removeFromCall(userId)
  })

  socket.on('call:decline', (e) => {
    const c = calls.get(Number(e?.channelId))
    if (c && stopRinging(c, userId)) settle(c, 'declined')
  })

  socket.on(
    'call:update',
    safely((e) => {
      const change = parse(updateSchema, e)
      const m = mine()
      if (!m || !allow('call-update', userId, 40, 20)) return
      if (!config.screenShare || !m.me.canVideo) change.screen &&= false
      if (!m.me.canVideo) change.camera &&= false
      Object.assign(m.me, change)
      publish(m.c)
    }),
  )

  socket.on(
    'call:signal',
    safely((e) => {
      const { to, toSid, data } = parse(signalSchema, e)
      const m = mine()
      const target = m?.c.participants.get(to)
      if (!m || !target || target.sid !== toSid || !allow('signal', userId, 1500, 60)) return
      io.to(target.socketId).emit('call:signal', { channelId: m.c.channelId, from: userId, fromSid: m.me.sid, toSid, data: data as SignalData })
    }),
  )

  socket.on(
    'call:kick',
    safely(async (e) => {
      const target = parse(id, e?.userId)
      const m = mine()
      if (!m || m.c.spaceId === null) return
      const [me, them] = await Promise.all([spaceRole(userId, m.c.spaceId, 'moderator'), spaceRole(target, m.c.spaceId)])
      if (ROLE_RANK[me.role] > ROLE_RANK[them.role]) removeFromCall(target, { channelId: m.c.channelId, notify: 'kicked' })
    }),
  )
}
