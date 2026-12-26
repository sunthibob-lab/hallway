import type { Channel, PresenceInfo, PublicUser } from '../../../shared/types'

const time = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' })
const day = new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'long', day: 'numeric' })
const short = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' })
const full = new Intl.DateTimeFormat(undefined, { dateStyle: 'full', timeStyle: 'short' })

export const formatTime = (iso: string) => time.format(new Date(iso))
export const formatFull = (iso: string) => full.format(new Date(iso))
export const formatMonth = (iso: string) => new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric' }).format(new Date(iso))

const dayStart = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
export const sameDay = (a: string, b: string) => dayStart(new Date(a)) === dayStart(new Date(b))

export function formatDay(iso: string) {
  const days = Math.round((dayStart(new Date()) - dayStart(new Date(iso))) / 86400_000)
  return days === 0 ? 'Today' : days === 1 ? 'Yesterday' : day.format(new Date(iso))
}
export function formatWhen(iso: string) {
  const days = Math.round((dayStart(new Date()) - dayStart(new Date(iso))) / 86400_000)
  return days === 0 ? formatTime(iso) : days === 1 ? `Yesterday, ${formatTime(iso)}` : `${short.format(new Date(iso))}, ${formatTime(iso)}`
}

export function ago(iso: string) {
  const min = Math.floor((Date.now() - Date.parse(iso)) / 60_000)
  if (min < 1) return 'just now'
  if (min < 60) return `${min} min ago`
  if (min < 1440) return `${Math.floor(min / 60)} hr ago`
  const days = Math.floor(min / 1440)
  return days === 1 ? 'yesterday' : days < 30 ? `${days} days ago` : short.format(new Date(iso))
}

export function until(iso: string) {
  const min = Math.max(1, Math.round((Date.parse(iso) - Date.now()) / 60_000))
  return min < 60 ? `${min} min` : min < 1440 ? `${Math.round(min / 60)} hr` : `${Math.round(min / 1440)} days`
}

export function duration(seconds: number) {
  const s = Math.max(0, Math.floor(seconds))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const pad = (n: number) => String(n).padStart(2, '0')
  return h ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`
}

export const fileSize = (n: number) => (n < 1024 ? `${n} B` : n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`)

export function presenceText(p: PresenceInfo | undefined) {
  switch (p?.status) {
    case 'online':
      return 'Online'
    case 'idle':
      return 'Away'
    case 'dnd':
      return 'Do not disturb'
    default:
      return p?.lastActive ? `Active ${ago(p.lastActive)}` : 'Offline'
  }
}

export function channelTitle(c: Channel, users: Record<number, PublicUser>, me: number): string {
  if (c.kind !== 'dm' && c.name) return c.name
  const others = c.memberIds.filter((id) => id !== me).map((id) => users[id]?.displayName ?? 'Someone')
  return others.join(', ') || (c.kind === 'dm' ? 'Deleted account' : 'Just you')
}
