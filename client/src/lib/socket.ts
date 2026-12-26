import { io, type Socket } from 'socket.io-client'
import type { ClientEvents, ServerEvents } from '../../../shared/types'
import { api } from './api'
import * as calls from './call'
import { notifyFriend, notifyMessage, notifyRing } from './notify'
import { startRinging, stopRinging } from './sound'
import {
  addUsers,
  allChannels,
  applyReaction,
  applyRead,
  bootstrap,
  dropMessage,
  loadMembers,
  markSeen,
  patchChannel,
  receiveMessage,
  refreshDm,
  refreshSpaceSoon,
  removeDm,
  removeSpace,
  replaceMessage,
  resyncThreads,
  setTyping,
  toast,
  useStore,
} from './store'

export let socket: Socket<ServerEvents, ClientEvents> | undefined
const { getState: get, setState: set } = useStore

/** Which road the live connection takes: "websocket", or "polling" when the network blocks WebSockets. */
export const transportName = () => socket?.io.engine?.transport?.name ?? null

export function connect() {
  if (socket) return
  const s: Socket<ServerEvents, ClientEvents> = (socket = io({
    // Starts with plain requests and moves to a WebSocket a moment later. The other way round, a
    // filter that silently drops WebSockets would leave the app waiting forever.
    transports: ['polling', 'websocket'],
    reconnectionDelayMax: 10_000,
  }))

  s.on('ready', async () => {
    try {
      await bootstrap()
      set({ live: 'online', liveSince: Date.now() })
      resyncThreads()
      calls.onLiveAgain()
    } catch {
      // The connection dropped again or the session ended; the next "ready" retries.
      if (s.connected) setTimeout(() => s.disconnect().connect(), 2000)
    }
  })
  s.on('disconnect', (reason) => {
    set({ live: 'connecting', liveSince: Date.now() })
    if (reason === 'io server disconnect' && get().phase === 'ready') setTimeout(() => s.connect(), 1500)
  })
  s.on('connect_error', (err) => {
    if (err.message === 'signed_out') return signedOut(null)
    set((x) => (x.live === 'offline' ? {} : { live: 'offline', liveSince: Date.now() }))
  })
  s.on('session:ended', ({ reason }) => signedOut(reason))

  s.on('message:new', ({ message, user, nonce }) => {
    addUsers([user])
    if (!allChannels(get()).some((c) => c.id === message.channelId)) {
      // The first message of a conversation this tab hasn't seen yet.
      void refreshDm(message.channelId).then((c) => c && message.authorId !== get().me.id && notifyMessage(message))
      return
    }
    const isNew = receiveMessage(message, nonce)
    if (!isNew || message.authorId === get().me.id) return
    patchChannel(message.channelId, (c) => ({ unread: c.unread + 1, mentions: c.mentions + (message.mentions.includes(get().me.id) ? 1 : 0) }))
    notifyMessage(message)
    // Give the list a moment to scroll before deciding whether it was seen.
    setTimeout(markSeen, 60)
  })
  s.on('message:update', ({ message }) => void replaceMessage(message))
  s.on('message:delete', ({ id, channelId }) => void dropMessage(channelId, id))
  s.on('reaction', (e) => applyReaction(e.channelId, e.messageId, e.emoji, e.userId, e.on))
  s.on('typing', (e) => setTyping(e.channelId, e.userId, true))
  s.on('read', (e) => applyRead(e.channelId, e.userId, e.messageId))
  s.on('presence', ({ userId, ...info }) => addUsers([], { [userId]: info }))
  s.on('user:update', (u) => addUsers([u]))
  s.on('me', (me) => {
    set({ me })
    addUsers([me])
  })
  s.on('friends', ({ state, users, presence, note }) => {
    addUsers(users, presence)
    set({ friends: state })
    if (note) notifyFriend(note)
  })
  s.on('dm:changed', ({ channelId }) => void refreshDm(channelId))
  s.on('dm:remove', ({ channelId }) => removeDm(channelId))
  s.on('space:changed', ({ spaceId }) => refreshSpaceSoon(spaceId))
  s.on('space:members', ({ spaceId }) => void (get().members[spaceId] && loadMembers(spaceId).catch(() => {})))
  s.on('space:remove', ({ spaceId, reason }) => {
    const name = get().spaces.find((x) => x.id === spaceId)?.name
    removeSpace(spaceId)
    if (name && reason !== 'left') toast(reason === 'deleted' ? `${name} was deleted.` : `You were ${reason === 'banned' ? 'banned' : 'removed'} from ${name}.`)
  })
  s.on('report:new', ({ spaceId }) => {
    const key = spaceId === null ? 'admin' : String(spaceId)
    set((x) => ({ openReports: { ...x.openReports, [key]: (x.openReports[key] ?? 0) + 1 } }))
    toast('A new report needs a look.')
  })

  s.on('call:state', (state) => {
    set((x) => ({ calls: { ...x.calls, [state.channelId]: state } }))
    calls.onCallState(state)
  })
  s.on('call:end', ({ channelId, reason }) => {
    set((x) => {
      const { [channelId]: _gone, ...rest } = x.calls
      return { calls: rest }
    })
    calls.onCallEnd(channelId, reason)
  })
  s.on('call:ring', (ring) => {
    addUsers([ring.from])
    if (!allChannels(get()).some((c) => c.id === ring.channelId)) void refreshDm(ring.channelId)
    set({ ring })
    if (get().me.statusPref !== 'dnd') {
      startRinging('incoming')
      notifyRing(ring)
    }
  })
  s.on('call:ring-stop', ({ channelId }) => {
    if (get().ring?.channelId !== channelId) return
    set({ ring: null })
    stopRinging()
  })
  s.on('call:signal', (e) => calls.onSignal(e))
  s.on('call:removed', (e) => calls.onRemoved(e))
}

function signedOut(reason: string | null) {
  calls.leave(false)
  stopRinging()
  socket?.removeAllListeners()
  socket?.disconnect()
  socket = undefined
  const { config, navOpen } = get()
  set({ ...useStore.getInitialState(), config, navOpen, phase: 'signed-out', notice: reason, me: get().me })
}

export async function logOut() {
  await api.post('/logout').catch(() => {})
  signedOut(null)
}

// ---- "Away" after ten minutes without touching the page ----

let idleTimer: number | undefined
let idle = false
const setIdle = (on: boolean) => {
  if (idle !== on) socket?.emit('idle', on)
  idle = on
}
const active = () => {
  clearTimeout(idleTimer)
  idleTimer = window.setTimeout(() => setIdle(true), 600_000)
  if (idle) setIdle(false)
}
let lastMove = 0
for (const e of ['pointerdown', 'keydown', 'pointermove', 'focus']) {
  window.addEventListener(e, () => {
    if (Date.now() - lastMove < 5000) return
    lastMove = Date.now()
    active()
  }, { passive: true })
}
active()

document.addEventListener('visibilitychange', () => {
  if (document.hidden) return
  markSeen()
  // Laptops drop connections while asleep. Don't wait for the retry timer.
  if (socket && !socket.connected) socket.connect()
})
window.addEventListener('focus', markSeen)
window.addEventListener('online', () => socket && !socket.connected && socket.connect())
window.addEventListener('offline', () => set({ live: 'offline', liveSince: Date.now() }))
