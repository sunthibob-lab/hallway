import { create } from 'zustand'
import type {
  Attachment,
  Bootstrap,
  CallState,
  Channel,
  FriendState,
  Me,
  Message,
  MessagePage,
  PresenceInfo,
  PublicConfig,
  PublicUser,
  Space,
  SpaceMember,
} from '../../../shared/types'
import { api, ApiError, errorText } from './api'

export interface Pending {
  nonce: string
  content: string
  files: Attachment[]
  replyTo: Message | null
  createdAt: string
  failed: string | null
}

export interface Thread {
  messages: Message[]
  pending: Pending[]
  reads: Record<number, number>
  hasOlder: boolean
  hasNewer: boolean
  loading: boolean
  error: string | null
  /** First unread message when the conversation was opened. */
  newFrom: number | null
}

export type Modal =
  | { type: 'settings'; tab?: string }
  | { type: 'space-settings'; spaceId: number; tab?: string }
  | { type: 'create-space' }
  | { type: 'join-space' }
  | { type: 'new-chat'; addTo?: number }
  | { type: 'invite'; spaceId: number }
  | { type: 'profile'; userId: number; spaceId?: number }
  | { type: 'report'; userId: number; message?: Message; spaceId?: number }
  | { type: 'channel'; spaceId: number; channel?: Channel; kind?: 'text' | 'voice' }
  | { type: 'confirm'; title: string; body: string; action: string; run: () => Promise<unknown> | void; danger?: boolean }
  | { type: 'image'; file: Attachment }
  | { type: 'rename-group'; channel: Channel }

export interface Toast {
  id: number
  text: string
  tone: 'info' | 'error' | 'success'
}

interface State {
  phase: 'loading' | 'signed-out' | 'ready' | 'unreachable'
  notice: string | null
  live: 'connecting' | 'online' | 'offline'
  liveSince: number
  me: Me
  config: PublicConfig
  users: Record<number, PublicUser>
  presence: Record<number, PresenceInfo>
  friends: FriendState
  dms: Channel[]
  spaces: Space[]
  calls: Record<number, CallState>
  threads: Record<number, Thread>
  typing: Record<number, Record<number, number>>
  members: Record<number, SpaceMember[]>
  ring: { channelId: number; from: PublicUser; video: boolean } | null
  modals: Modal[]
  toasts: Toast[]
  openReports: Record<string, number>
  /** The conversation on screen, if any. */
  activeChannel: number | null
  nearBottom: boolean
  navOpen: boolean
  panel: 'members' | 'search' | null
}

export const useStore = create<State>(() => ({
  phase: 'loading',
  notice: null,
  live: 'connecting',
  liveSince: Date.now(),
  // Filled before any screen that needs them is shown.
  me: undefined as unknown as Me,
  config: undefined as unknown as PublicConfig,
  users: {},
  presence: {},
  friends: { friends: [], incoming: [], outgoing: [], blocked: [] },
  dms: [],
  spaces: [],
  calls: {},
  threads: {},
  typing: {},
  members: {},
  ring: null,
  modals: [],
  toasts: [],
  openReports: {},
  activeChannel: null,
  nearBottom: true,
  navOpen: true,
  panel: window.innerWidth >= 1180 ? 'members' : null,
}))

const { getState: get, setState: set } = useStore

// ---- Small helpers ----

let counter = 1
export function toast(text: string, tone: Toast['tone'] = 'info') {
  const id = counter++
  set((s) => ({ toasts: [...s.toasts.filter((t) => t.text !== text).slice(-2), { id, text, tone }] }))
  setTimeout(() => dismissToast(id), tone === 'error' ? 7000 : 4000)
}
export const dismissToast = (id: number) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }))
export const openModal = (modal: Modal) => set((s) => ({ modals: [...s.modals, modal] }))
export const closeModal = () => set((s) => ({ modals: s.modals.slice(0, -1) }))

/** Runs something and shows a message if it fails. Returns undefined on failure. */
export async function attempt<T>(fn: () => Promise<T>, success?: string): Promise<T | undefined> {
  try {
    const out = await fn()
    if (success) toast(success, 'success')
    return out
  } catch (e) {
    toast(errorText(e), 'error')
  }
}

export function addUsers(list: PublicUser[], presence?: Record<number, PresenceInfo>) {
  if (!list.length && !presence) return
  set((s) => {
    const users = { ...s.users }
    for (const u of list) users[u.id] = u
    return presence ? { users, presence: { ...s.presence, ...presence } } : { users }
  })
}

export const allChannels = (s: State) => [...s.dms, ...s.spaces.flatMap((x) => x.channels)]
export const findChannel = (s: State, id: number | null) => s.dms.find((c) => c.id === id) ?? s.spaces.flatMap((x) => x.channels).find((c) => c.id === id)

export function patchChannel(id: number, change: (c: Channel) => Partial<Channel>) {
  const edit = (c: Channel) => (c.id === id ? { ...c, ...change(c) } : c)
  set((s) =>
    s.dms.some((c) => c.id === id)
      ? { dms: s.dms.map(edit) }
      : { spaces: s.spaces.map((sp) => (sp.channels.some((c) => c.id === id) ? { ...sp, channels: sp.channels.map(edit) } : sp)) },
  )
}

const byRecent = (list: Channel[]) => [...list].sort((a, b) => (b.lastMessageAt ?? '9').localeCompare(a.lastMessageAt ?? '9'))

// ---- Loading ----

export async function loadConfig() {
  try {
    const config = await api.get<PublicConfig>('/config')
    set({ config })
    return true
  } catch {
    set({ phase: 'unreachable' })
    return false
  }
}

/** Loads (or, after a reconnect, refreshes) everything the main screen shows. */
export async function bootstrap() {
  const b = await api.get<Bootstrap>('/bootstrap')
  set((s) => ({
    phase: 'ready',
    notice: null,
    me: b.me,
    config: b.config,
    users: { ...s.users, ...Object.fromEntries(b.users.map((u) => [u.id, u])) },
    presence: { ...s.presence, ...b.presence },
    friends: b.friends,
    dms: b.dms,
    spaces: b.spaces,
    calls: Object.fromEntries(b.calls.map((c) => [c.channelId, c])),
  }))
}

export async function refreshDm(channelId: number) {
  try {
    const r = await api.get<{ channel: Channel; users: PublicUser[]; presence: Record<number, PresenceInfo> }>(`/dms/${channelId}`)
    addUsers(r.users, r.presence)
    set((s) => ({ dms: byRecent([...s.dms.filter((c) => c.id !== channelId), r.channel]) }))
    return r.channel
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) removeDm(channelId)
  }
}
export const removeDm = (channelId: number) => set((s) => ({ dms: s.dms.filter((c) => c.id !== channelId) }))

const refreshing = new Map<number, number>()
/** Many small changes can arrive together, so wait a moment and fetch once. */
export function refreshSpaceSoon(spaceId: number) {
  clearTimeout(refreshing.get(spaceId))
  refreshing.set(spaceId, window.setTimeout(() => refreshSpace(spaceId).catch(() => {}), 80 + Math.random() * 250))
}
export async function refreshSpace(spaceId: number) {
  try {
    putSpace(await api.get<Space>(`/spaces/${spaceId}`))
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) removeSpace(spaceId)
  }
}
export const putSpace = (space: Space) =>
  set((s) => ({ spaces: s.spaces.some((x) => x.id === space.id) ? s.spaces.map((x) => (x.id === space.id ? space : x)) : [...s.spaces, space] }))
export const removeSpace = (spaceId: number) => set((s) => ({ spaces: s.spaces.filter((x) => x.id !== spaceId) }))

export async function loadMembers(spaceId: number) {
  const r = await api.get<{ members: SpaceMember[]; users: PublicUser[]; presence: Record<number, PresenceInfo> }>(`/spaces/${spaceId}/members`)
  addUsers(r.users, r.presence)
  set((s) => ({ members: { ...s.members, [spaceId]: r.members } }))
}

export async function openDm(userId: number): Promise<number | undefined> {
  const known = get().dms.find((c) => c.kind === 'dm' && c.memberIds.includes(userId))
  if (known) return known.id
  const r = await attempt(() => api.post<{ channel: Channel; users: PublicUser[]; presence: Record<number, PresenceInfo> }>('/dms', { userId }))
  if (!r) return
  addUsers(r.users, r.presence)
  set((s) => ({ dms: byRecent([...s.dms.filter((c) => c.id !== r.channel.id), r.channel]) }))
  return r.channel.id
}

// ---- Messages ----

const emptyThread: Thread = { messages: [], pending: [], reads: {}, hasOlder: false, hasNewer: false, loading: false, error: null, newFrom: null }
const patchThread = (id: number, change: (t: Thread) => Partial<Thread>) => set((s) => ({ threads: { ...s.threads, [id]: { ...(s.threads[id] ?? emptyThread), ...change(s.threads[id] ?? emptyThread) } } }))

const MAX_LOADED = 300

function firstUnread(messages: Message[], unread: number, me: number) {
  if (!unread) return null
  let left = unread
  for (let i = messages.length - 1; i >= 0; i--) if (messages[i].authorId !== me && --left === 0) return messages[i].id
  return messages[0]?.id ?? null
}

async function loadPage(channelId: number, query: string, merge: (t: Thread, p: MessagePage) => Partial<Thread>) {
  if (get().threads[channelId]?.loading) return
  patchThread(channelId, () => ({ loading: true, error: null }))
  try {
    const page = await api.get<MessagePage>(`/channels/${channelId}/messages${query}`)
    addUsers(page.users)
    patchThread(channelId, (t) => ({ ...merge(t, page), reads: page.reads ? { ...t.reads, ...page.reads } : t.reads, loading: false }))
  } catch (e) {
    patchThread(channelId, () => ({ loading: false, error: errorText(e) }))
  }
}

export function openThread(channelId: number) {
  const s = get()
  const t = s.threads[channelId]
  const unread = findChannel(s, channelId)?.unread ?? 0
  if (t?.messages.length && !t.hasNewer) {
    patchThread(channelId, (x) => ({ newFrom: firstUnread(x.messages, unread, s.me.id) }))
    return
  }
  return loadLatest(channelId, unread)
}
export const loadLatest = (channelId: number, unread = 0) =>
  loadPage(channelId, '', (_t, p) => ({ messages: p.messages, hasOlder: p.hasOlder, hasNewer: false, newFrom: firstUnread(p.messages, unread, get().me.id) }))
export const loadAround = (channelId: number, messageId: number) =>
  loadPage(channelId, `?around=${messageId}`, (_t, p) => ({ messages: p.messages, hasOlder: p.hasOlder, hasNewer: p.hasNewer, newFrom: null }))
export const loadOlder = (channelId: number) => {
  const first = get().threads[channelId]?.messages[0]
  if (!first) return
  return loadPage(channelId, `?before=${first.id}`, (t, p) => {
    const all = [...p.messages, ...t.messages]
    // Keep memory flat on long scrolls: let go of the far end.
    return { messages: all.slice(0, MAX_LOADED), hasOlder: p.hasOlder, hasNewer: t.hasNewer || all.length > MAX_LOADED }
  })
}
export const loadNewer = (channelId: number) => {
  const last = get().threads[channelId]?.messages.at(-1)
  if (!last) return
  return loadPage(channelId, `?after=${last.id}`, (t, p) => {
    const have = new Set(t.messages.map((m) => m.id))
    const all = [...t.messages, ...p.messages.filter((m) => !have.has(m.id))]
    return { messages: all.slice(-MAX_LOADED), hasNewer: p.hasNewer, hasOlder: t.hasOlder || all.length > MAX_LOADED }
  })
}

/** After a reconnect: refresh what is on screen, forget the rest so it reloads when opened. */
export function resyncThreads() {
  const { activeChannel, threads } = get()
  const active = activeChannel !== null ? threads[activeChannel] : undefined
  set({ threads: Object.fromEntries(Object.entries(threads).flatMap(([id, t]) => (Number(id) === activeChannel ? [[id, { ...t, loading: false }]] : t.pending.length ? [[id, { ...emptyThread, pending: t.pending }]] : []))) })
  if (active && !active.hasNewer) void loadLatest(activeChannel!)
}

export async function sendMessage(channelId: number, content: string, files: Attachment[], replyTo: Message | null, retry?: Pending) {
  const p: Pending = retry ? { ...retry, failed: null } : { nonce: crypto.getRandomValues(new Uint32Array(2)).join('-'), content, files, replyTo, createdAt: new Date().toISOString(), failed: null }
  patchThread(channelId, (t) => ({ pending: [...t.pending.filter((x) => x.nonce !== p.nonce), p] }))
  try {
    const message = await api.post<Message>(`/channels/${channelId}/messages`, { content: p.content, nonce: p.nonce, replyTo: p.replyTo?.id, fileIds: p.files.map((f) => f.id) })
    receiveMessage(message, p.nonce)
  } catch (e) {
    patchThread(channelId, (t) => ({ pending: t.pending.map((x) => (x.nonce === p.nonce ? { ...x, failed: errorText(e) } : x)) }))
  }
}
export const dropPending = (channelId: number, nonce: string) => patchThread(channelId, (t) => ({ pending: t.pending.filter((p) => p.nonce !== nonce) }))

/** Returns true when the message is new to this tab. */
export function receiveMessage(message: Message, nonce?: string): boolean {
  const { channelId } = message
  const s = get()
  const t = s.threads[channelId]
  const isNew = !t?.messages.some((m) => m.id === message.id)
  if (t) {
    patchThread(channelId, (x) => ({
      pending: nonce ? x.pending.filter((p) => p.nonce !== nonce) : x.pending,
      // While reading old messages, new ones load when the person scrolls down.
      messages: isNew && !x.hasNewer ? [...x.messages, message].sort((a, b) => a.id - b.id).slice(-MAX_LOADED) : x.messages,
      // Writing in a chat means having read it.
      reads: x.reads[message.authorId] !== undefined ? { ...x.reads, [message.authorId]: message.id } : x.reads,
    }))
  }
  if (isNew) patchChannel(channelId, () => ({ lastMessageAt: message.createdAt }))
  if (isNew && s.dms.some((c) => c.id === channelId)) set((x) => ({ dms: byRecent(x.dms) }))
  if (s.typing[channelId]?.[message.authorId]) setTyping(channelId, message.authorId, false)
  return isNew
}

export const replaceMessage = (m: Message) => get().threads[m.channelId] && patchThread(m.channelId, (t) => ({ messages: t.messages.map((x) => (x.id === m.id ? m : x)) }))
export const dropMessage = (channelId: number, id: number) =>
  get().threads[channelId] &&
  patchThread(channelId, (t) => ({ messages: t.messages.filter((m) => m.id !== id).map((m) => (m.replyTo?.id === id ? { ...m, replyTo: null } : m)) }))

export function applyReaction(channelId: number, messageId: number, emoji: string, userId: number, on: boolean) {
  if (!get().threads[channelId]) return
  patchThread(channelId, (t) => ({
    messages: t.messages.map((m) => {
      if (m.id !== messageId) return m
      const existing = m.reactions.find((r) => r.emoji === emoji)
      if (on && !existing) return { ...m, reactions: [...m.reactions, { emoji, userIds: [userId] }] }
      return {
        ...m,
        reactions: m.reactions
          .map((r) => (r.emoji !== emoji ? r : { ...r, userIds: on ? [...new Set([...r.userIds, userId])] : r.userIds.filter((u) => u !== userId) }))
          .filter((r) => r.userIds.length),
      }
    }),
  }))
}

export function toggleReaction(m: Message, emoji: string) {
  const me = get().me.id
  const on = !m.reactions.find((r) => r.emoji === emoji)?.userIds.includes(me)
  applyReaction(m.channelId, m.id, emoji, me, on)
  const path = `/messages/${m.id}/reactions/${encodeURIComponent(emoji)}`
  ;(on ? api.put(path) : api.del(path)).catch((e) => {
    applyReaction(m.channelId, m.id, emoji, me, !on)
    toast(errorText(e), 'error')
  })
}

export function applyRead(channelId: number, userId: number, messageId: number) {
  if (userId === get().me.id) return patchChannel(channelId, () => ({ unread: 0, mentions: 0 }))
  if (get().threads[channelId]) patchThread(channelId, (t) => ({ reads: { ...t.reads, [userId]: Math.max(messageId, t.reads[userId] ?? 0) } }))
}

/** Marks the open conversation as read, if the person can actually see its newest message. */
export function markSeen() {
  const s = get()
  const id = s.activeChannel
  if (id === null || !s.nearBottom || document.hidden) return
  const t = s.threads[id]
  const last = t?.messages.at(-1)
  if (!last || t!.hasNewer || !findChannel(s, id)?.unread) return
  patchChannel(id, () => ({ unread: 0, mentions: 0 }))
  api.post(`/channels/${id}/read`, { messageId: last.id }).catch(() => {})
}

export function setTyping(channelId: number, userId: number, on: boolean) {
  set((s) => {
    const { [userId]: _old, ...rest } = s.typing[channelId] ?? {}
    return { typing: { ...s.typing, [channelId]: on ? { ...rest, [userId]: Date.now() + 5000 } : rest } }
  })
}
setInterval(() => {
  const now = Date.now()
  for (const [c, who] of Object.entries(get().typing)) for (const [u, end] of Object.entries(who)) if (end < now) setTyping(Number(c), Number(u), false)
}, 2000)

export const isBlocked = (id: number) => get().friends.blocked.includes(id)

// Side by side with another window there's no room for the member list: it would cover the chat.
window.matchMedia('(max-width: 1179px)').addEventListener('change', (e) => {
  if (e.matches && useStore.getState().panel === 'members') useStore.setState({ panel: null })
})
