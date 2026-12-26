import type { Message, PublicUser } from '../../../shared/types'
import { fileUrl } from './api'
import { channelTitle } from './format'
import { usePrefs } from './prefs'
import { playMessage } from './sound'
import { allChannels, findChannel, isBlocked, toast, useStore } from './store'

const get = useStore.getState

export const canNotify = () => 'Notification' in window

/** Set by the app so a click on a notification can open the right place. */
export const nav = { go: (_path: string) => {} }

export const pathFor = (channelId: number) => {
  const c = findChannel(get(), channelId)
  return c?.spaceId ? `/s/${c.spaceId}/${c.id}` : `/c/${channelId}`
}

function show(title: string, body: string, opts: { tag: string; icon?: string | null; path: string; sticky?: boolean }) {
  if (!usePrefs.getState().desktop || !canNotify() || Notification.permission !== 'granted' || document.hasFocus()) return
  try {
    const n = new Notification(title, { body, tag: opts.tag, icon: opts.icon ? fileUrl(opts.icon) : '/icon.svg', silent: true, requireInteraction: opts.sticky })
    n.onclick = () => {
      window.focus()
      nav.go(opts.path)
      n.close()
    }
    if (!opts.sticky) setTimeout(() => n.close(), 8000)
  } catch {
    // Some browsers allow notifications only from installed apps.
  }
}

export function notifyMessage(m: Message) {
  const s = get()
  const c = findChannel(s, m.channelId)
  if (!c || m.type !== 'text' || s.me.statusPref === 'dnd' || isBlocked(m.authorId)) return
  // Space channels stay quiet unless someone mentions you.
  const mentioned = m.mentions.includes(s.me.id)
  if (c.muted ? !mentioned : c.spaceId !== null && !mentioned) return
  if (s.activeChannel === c.id && document.hasFocus()) return
  playMessage()
  const author = s.users[m.authorId]
  const where = c.spaceId !== null ? ` in #${c.name}` : c.kind === 'group_dm' ? ` in ${channelTitle(c, s.users, s.me.id)}` : ''
  show(`${author?.displayName ?? 'Someone'}${where}`, m.content.slice(0, 140) || 'Sent a file', { tag: `m${c.id}`, icon: author?.avatar, path: pathFor(c.id) })
}

export function notifyRing(ring: { channelId: number; from: PublicUser; video: boolean }) {
  show(`${ring.from.displayName} is calling`, ring.video ? 'Video call' : 'Voice call', { tag: 'ring', icon: ring.from.avatar, path: pathFor(ring.channelId), sticky: true })
}

export function notifyFriend(note: { kind: 'request' | 'accepted'; userId: number }) {
  const u = get().users[note.userId]
  if (!u) return
  toast(note.kind === 'request' ? `${u.displayName} wants to be friends.` : `You and ${u.displayName} are now friends.`, 'success')
  if (note.kind === 'request' && get().me.statusPref !== 'dnd') playMessage()
}

// The tab title shows how much is waiting.
let lastTitle = ''
useStore.subscribe((s) => {
  if (s.phase !== 'ready') return
  const n = allChannels(s).reduce((sum, c) => sum + (c.muted ? c.mentions : c.spaceId === null ? c.unread : c.mentions), 0) + s.friends.incoming.length
  const title = s.ring ? `${s.ring.from.displayName} is calling · Hallway` : n ? `(${n > 99 ? '99+' : n}) Hallway` : 'Hallway'
  if (title !== lastTitle) document.title = lastTitle = title
})
