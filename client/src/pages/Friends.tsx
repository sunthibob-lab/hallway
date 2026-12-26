import { Check, MessageSquare, Phone, UserPlus, Video, X } from 'lucide-react'
import { useState } from 'react'
import { useLocation } from 'wouter'
import { api } from '../lib/api'
import { join } from '../lib/call'
import { presenceText } from '../lib/format'
import { attempt, openDm, openModal, useStore } from '../lib/store'
import { BackButton } from '../components/ChatView'
import { Badge, Button, Empty, FormError, IconButton, useAction, UserAvatar } from '../components/ui'

type Tab = 'online' | 'all' | 'requests'

export function Friends() {
  const f = useStore((s) => s.friends)
  const users = useStore((s) => s.users)
  const presence = useStore((s) => s.presence)
  const [tab, setTab] = useState<Tab>(f.incoming.length ? 'requests' : 'online')
  const byName = (a: number, b: number) => (users[a]?.displayName ?? '').localeCompare(users[b]?.displayName ?? '')
  const online = f.friends.filter((id) => (presence[id]?.status ?? 'offline') !== 'offline')
  const list = [...(tab === 'online' ? online : f.friends)].sort(byName)
  const tabs: [Tab, string, number][] = [['online', 'Online', 0], ['all', 'All', 0], ['requests', 'Requests', f.incoming.length]]
  return (
    <div className="flex h-full flex-col">
      <header className="flex h-14 shrink-0 items-center gap-2 border-b border-line/70 px-2 sm:px-4">
        <BackButton />
        <h1 className="mr-2 text-base">Friends</h1>
        <div role="tablist" className="flex gap-1">
          {tabs.map(([id, label, n]) => (
            <button key={id} role="tab" aria-selected={tab === id} onClick={() => setTab(id)} className={`flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-sm font-medium ${tab === id ? 'bg-raised text-chalk' : 'text-muted hover:text-chalk'}`}>
              {label} <Badge n={n} />
            </button>
          ))}
        </div>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-2xl px-4 py-5">
          <AddFriend />
          {tab === 'requests' ? (
            <Requests />
          ) : list.length ? (
            <ul className="mt-5">{list.map((id) => <FriendRow key={id} id={id} />)}</ul>
          ) : f.friends.length ? (
            <Empty title="No one’s around right now" action={<Button onClick={() => setTab('all')}>See all friends</Button>}>You can still send a message. They’ll see it when they’re back.</Empty>
          ) : (
            <Empty title="Add your first friend">Ask a friend for their username, type it above, and you can chat as soon as they accept.</Empty>
          )}
        </div>
      </div>
    </div>
  )
}

function AddFriend() {
  const [name, setName] = useState('')
  const [sent, setSent] = useState<string | null>(null)
  const { busy, error, run, setError } = useAction()
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        if (!name.trim()) return
        void run(async () => {
          const r = await api.post<{ status: string }>('/friends', { username: name })
          setSent(r.status === 'friends' ? `You and @${name.replace(/^@/, '')} are now friends.` : `Request sent to @${name.replace(/^@/, '')}.`)
          setName('')
        })
      }}
    >
      <label htmlFor="add-friend" className="mb-1.5 block font-medium">Add a friend by username</label>
      <div className="flex gap-2">
        <input id="add-friend" value={name} onChange={(e) => (setName(e.target.value), setSent(null), setError(null))} placeholder="@username" autoCapitalize="none" autoComplete="off" spellCheck={false} maxLength={21} className="field" />
        <Button type="submit" tone="primary" busy={busy} disabled={!name.trim()}><UserPlus size={17} /> Add</Button>
      </div>
      <div className="mt-2">
        <FormError>{error}</FormError>
        {sent && <p role="status" className="text-sm text-go">{sent}</p>}
      </div>
    </form>
  )
}

function FriendRow({ id }: { id: number }) {
  const user = useStore((s) => s.users[id])
  const presence = useStore((s) => s.presence[id])
  const [, go] = useLocation()
  const open = async (call?: 'voice' | 'video') => {
    const c = await openDm(id)
    if (!c) return
    go(`/c/${c}`)
    if (call) void join(c, { camera: call === 'video' })
  }
  return (
    <li className="flex items-center gap-3 rounded-2xl px-2 py-2 hover:bg-raised/60">
      <button onClick={() => openModal({ type: 'profile', userId: id })} className="flex min-w-0 flex-1 items-center gap-3 rounded-xl text-left">
        <UserAvatar id={id} size={42} withStatus />
        <span className="min-w-0 leading-tight">
          <span className="block truncate font-semibold">{user?.displayName}</span>
          <span className="block truncate text-sm text-muted">{presenceText(presence)}</span>
        </span>
      </button>
      <IconButton label={`Message ${user?.displayName}`} onClick={() => open()}><MessageSquare size={19} /></IconButton>
      <IconButton label={`Call ${user?.displayName}`} onClick={() => open('voice')}><Phone size={18} /></IconButton>
      <IconButton label={`Video call ${user?.displayName}`} onClick={() => open('video')}><Video size={20} /></IconButton>
    </li>
  )
}

function Requests() {
  const f = useStore((s) => s.friends)
  const users = useStore((s) => s.users)
  if (!f.incoming.length && !f.outgoing.length) return <Empty title="No requests waiting">New friend requests show up here.</Empty>
  const row = (id: number, actions: React.ReactNode) => (
    <li key={id} className="flex items-center gap-3 rounded-2xl px-2 py-2 hover:bg-raised/60">
      <button onClick={() => openModal({ type: 'profile', userId: id })} className="flex min-w-0 flex-1 items-center gap-3 rounded-xl text-left">
        <UserAvatar id={id} size={42} />
        <span className="min-w-0 leading-tight">
          <span className="block truncate font-semibold">{users[id]?.displayName}</span>
          <span className="block truncate text-sm text-muted">@{users[id]?.username}</span>
        </span>
      </button>
      {actions}
    </li>
  )
  const drop = (id: number) => attempt(() => api.del(`/friends/${id}`))
  return (
    <div className="mt-5 space-y-5">
      {f.incoming.length > 0 && (
        <section>
          <h2 className="px-2 pb-1 font-sans text-sm font-semibold text-muted">Want to be friends</h2>
          <ul>{f.incoming.map((id) => row(id, <>
            <Button small tone="go" onClick={() => attempt(() => api.post(`/friends/${id}/accept`))}><Check size={16} /> Accept</Button>
            <Button small onClick={() => drop(id)}><X size={16} /> Decline</Button>
          </>))}</ul>
        </section>
      )}
      {f.outgoing.length > 0 && (
        <section>
          <h2 className="px-2 pb-1 font-sans text-sm font-semibold text-muted">Waiting for an answer</h2>
          <ul>{f.outgoing.map((id) => row(id, <Button small onClick={() => drop(id)}>Cancel</Button>))}</ul>
        </section>
      )}
    </div>
  )
}
