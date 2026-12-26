import { Clock3, Search, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { Channel, Message, PublicUser, Space, SpaceMember } from '../../../shared/types'
import { api, errorText } from '../lib/api'
import { channelTitle, formatWhen } from '../lib/format'
import { nav, pathFor } from '../lib/notify'
import { addUsers, findChannel, loadMembers, openModal, useStore } from '../lib/store'
import { useFilter } from '../lib/safety'
import { Button, IconButton, Spinner, UserAvatar } from './ui'

function Side({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <aside aria-label={title} className="fixed inset-y-0 right-0 z-30 flex w-[min(320px,88vw)] flex-col border-l border-line/70 bg-side shadow-2xl xl:static xl:z-auto xl:w-64 xl:shadow-none">
      <div className="flex h-14 shrink-0 items-center justify-between pl-4 pr-2">
        <h2 className="text-base">{title}</h2>
        <IconButton label={`Close ${title.toLowerCase()}`} onClick={() => useStore.setState({ panel: null })}><X size={18} /></IconButton>
      </div>
      {children}
    </aside>
  )
}

const ROLE_LABEL = { owner: 'Owner', admin: 'Admin', moderator: 'Moderator', member: '' }

export function MembersPanel({ channel, space }: { channel: Channel; space?: Space }) {
  const members = useStore((s) => (space ? s.members[space.id] : undefined))
  const presence = useStore((s) => s.presence)
  const users = useStore((s) => s.users)
  useEffect(() => {
    if (space) void loadMembers(space.id).catch(() => {})
  }, [space?.id])

  const list: Pick<SpaceMember, 'userId' | 'role' | 'timeoutUntil'>[] = space ? (members ?? []).filter((m) => !channel.staffOnly || m.role !== 'member') : channel.memberIds.map((userId) => ({ userId, role: 'member', timeoutUntil: null }))
  const isOn = (id: number) => (presence[id]?.status ?? 'offline') !== 'offline'
  const sorted = [...list].sort((a, b) => (users[a.userId]?.displayName ?? '').localeCompare(users[b.userId]?.displayName ?? ''))
  const row = (m: (typeof list)[number]) => (
    <button key={m.userId} onClick={() => openModal({ type: 'profile', userId: m.userId, spaceId: space?.id })} className={`flex w-full items-center gap-2.5 rounded-xl px-2 py-1.5 text-left hover:bg-raised ${isOn(m.userId) ? '' : 'opacity-55'}`}>
      <UserAvatar id={m.userId} size={32} withStatus />
      <span className="min-w-0 flex-1 leading-tight">
        <span className="block truncate text-sm font-medium">{users[m.userId]?.displayName}</span>
        {ROLE_LABEL[m.role] && <span className="block text-xs text-pencil-ink">{ROLE_LABEL[m.role]}</span>}
      </span>
      {m.timeoutUntil && <span title="Has a timeout"><Clock3 size={14} className="text-eraser" /></span>}
    </button>
  )
  const groups = [
    ['Here now', sorted.filter((m) => isOn(m.userId))],
    ['Offline', sorted.filter((m) => !isOn(m.userId))],
  ] as const
  return (
    <Side title="Members">
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-4">
        {space && !members && <div className="grid place-items-center py-8"><Spinner /></div>}
        {groups.map(([label, people]) => people.length > 0 && (
          <section key={label}>
            <h3 className="px-2 pb-1 pt-3 font-sans text-xs font-semibold text-muted">{label} ({people.length})</h3>
            {people.map(row)}
          </section>
        ))}
      </div>
    </Side>
  )
}

export function SearchPanel({ channel, space }: { channel: Channel; space?: Space }) {
  const [q, setQ] = useState('')
  const [wide, setWide] = useState(false)
  const [res, setRes] = useState<{ messages: Message[]; hasMore: boolean } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const turn = useRef(0)
  const filter = useFilter()

  const load = async (before?: number) => {
    const mine = ++turn.current
    setBusy(true)
    try {
      const scope = wide ? (space ? `&spaceId=${space.id}` : '') : `&channelId=${channel.id}`
      const r = await api.get<{ messages: Message[]; users: PublicUser[]; hasMore: boolean }>(`/search?q=${encodeURIComponent(q.trim())}${scope}${before ? `&before=${before}` : ''}`)
      if (mine !== turn.current) return
      addUsers(r.users)
      setError(null)
      setRes((old) => ({ messages: before && old ? [...old.messages, ...r.messages] : r.messages, hasMore: r.hasMore }))
    } catch (e) {
      if (mine === turn.current) setError(errorText(e))
    } finally {
      if (mine === turn.current) setBusy(false)
    }
  }
  useEffect(() => {
    if (q.trim().length < 2) {
      turn.current++
      setRes(null)
      setBusy(false)
      return
    }
    const t = setTimeout(load, 300)
    return () => clearTimeout(t)
  }, [q, wide, channel.id])

  const s = useStore.getState()
  const open = (m: Message) => {
    nav.go(`${pathFor(m.channelId)}?m=${m.id}`)
    if (window.innerWidth < 1280) useStore.setState({ panel: null })
  }
  return (
    <Side title="Search">
      <div className="space-y-2 px-3 pb-3">
        <div className="relative">
          <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
          <input autoFocus type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a message" aria-label="Find a message" className="field pl-9" />
        </div>
        <div className="flex gap-1 rounded-xl bg-raised p-1 text-sm" role="group" aria-label="Where to search">
          {[[false, 'This chat'], [true, space ? 'Whole space' : 'Everywhere']].map(([v, label]) => (
            <button key={String(v)} aria-pressed={wide === v} onClick={() => setWide(v as boolean)} className={`flex-1 rounded-lg py-1 ${wide === v ? 'bg-board font-medium' : 'text-muted'}`}>{label}</button>
          ))}
        </div>
      </div>
      <div className="min-h-0 flex-1 space-y-1 overflow-y-auto px-2 pb-4">
        {error && <p className="px-2 text-sm text-eraser">{error}</p>}
        {res?.messages.map((m) => {
          const c = findChannel(s, m.channelId)
          return (
            <button key={m.id} onClick={() => open(m)} className="block w-full rounded-xl p-2.5 text-left hover:bg-raised">
              <span className="flex items-center gap-2 text-sm">
                <UserAvatar id={m.authorId} size={20} />
                <b className="truncate font-medium">{s.users[m.authorId]?.displayName}</b>
              </span>
              <span className="mt-0.5 line-clamp-3 text-sm" style={{ overflowWrap: 'anywhere' }}>{filter(m.content)}</span>
              <span className="mt-0.5 block text-xs text-faint">{formatWhen(m.createdAt)}{wide && c && ` · ${c.spaceId ? '#' : ''}${channelTitle(c, s.users, s.me.id)}`}</span>
            </button>
          )
        })}
        {busy && <div className="grid place-items-center py-4"><Spinner /></div>}
        {res && !res.messages.length && !busy && <p className="px-2 py-4 text-sm text-muted">No messages contain “{q.trim()}”.</p>}
        {res?.hasMore && !busy && <Button small className="w-full" onClick={() => load(res.messages.at(-1)!.id)}>Show more</Button>}
      </div>
    </Side>
  )
}
