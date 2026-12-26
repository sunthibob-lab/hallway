import { ChevronDown, Compass, Hash, Home, LogOut, Megaphone, Moon, PenSquare, Plus, Settings, Shield, UserPlus, Users, Volume2 } from 'lucide-react'
import { Link, useLocation } from 'wouter'
import type { Channel, Space } from '../../../shared/types'
import { api, fileUrl } from '../lib/api'
import { join, useCall } from '../lib/call'
import { channelTitle, presenceText } from '../lib/format'
import { attempt, openModal, useStore } from '../lib/store'
import { CallDock } from './Call'
import { Avatar, Badge, hueColor, IconButton, Menu, StatusDot, useAnchor, UserAvatar } from './ui'

const closeNav = () => useStore.setState({ navOpen: false })

export function SpaceIcon({ space, size = 40 }: { space: { name: string; icon: string | null; hue: number }; size?: number }) {
  return space.icon ? (
    <img src={fileUrl(space.icon)} alt="" width={size} height={size} className="shrink-0 rounded-[30%] object-cover" style={{ width: size, height: size }} />
  ) : (
    <span aria-hidden className="grid shrink-0 place-items-center rounded-[30%] font-display font-bold text-[#1c2522]" style={{ background: hueColor(space.hue), width: size, height: size, fontSize: size * 0.38 }}>
      {initials(space.name)}
    </span>
  )
}
const initials = (name: string) => name.split(/\s+/).slice(0, 2).map((w) => [...w][0]).join('').toUpperCase()

const spaceCount = (s: Space) => s.channels.reduce((n, c) => n + c.mentions, 0)
const spaceLit = (s: Space, calls: Record<number, unknown>) => s.channels.some((c) => (c.unread > 0 && !c.muted) || calls[c.id])

export function Rail() {
  const [path] = useLocation()
  const spaces = useStore((s) => s.spaces)
  const calls = useStore((s) => s.calls)
  const waiting = useStore((s) => s.friends.incoming.length + s.dms.reduce((n, c) => n + (c.muted ? c.mentions : c.unread), 0))
  const isAdmin = useStore((s) => s.me.isAdmin)
  const publicSpaces = useStore((s) => s.config.publicSpaces)
  const add = useAnchor()
  const home = !path.startsWith('/s/') && path !== '/discover' && path !== '/admin'
  const tool = 'relative grid h-10 w-10 shrink-0 place-items-center rounded-xl transition-colors'
  return (
    <nav aria-label="Spaces" className="flex w-[60px] shrink-0 flex-col items-center gap-3.5 overflow-y-auto bg-wall py-3" style={{ scrollbarWidth: 'none' }}>
      <Link href="/" aria-label={`Home${waiting ? `, ${waiting} new` : ''}`} title="Home" aria-current={home ? 'page' : undefined} className={`${tool} ${home ? 'bg-pencil text-on-pencil' : 'bg-raised text-chalk hover:bg-hover'}`}>
        <Home size={20} />
        {waiting > 0 && !home && <span className="absolute -right-1.5 -top-1.5"><Badge n={waiting} /></span>}
      </Link>
      <span className="h-px w-8 shrink-0 bg-line" />
      {spaces.map((s) => {
        const here = path.startsWith(`/s/${s.id}`)
        const lit = spaceLit(s, calls)
        const n = spaceCount(s)
        return (
          <Link key={s.id} href={`/s/${s.id}`} title={s.name} aria-label={`${s.name}${lit ? ', something new' : ''}`} aria-current={here ? 'page' : undefined} className="door">
            <span className="door-inside" />
            <span className="door-leaf text-[#1c2522]" style={{ background: hueColor(s.hue) }}>
              {s.icon ? <img src={fileUrl(s.icon)} alt="" className="absolute inset-0 h-full w-full object-cover" /> : initials(s.name)}
              <span className="absolute right-1.5 top-1/2 mt-2 h-1.5 w-1.5 rounded-full bg-[#1c2522]/70" />
            </span>
            {lit && <span className="door-light" />}
            {n > 0 && <span className="absolute -right-2 -top-1.5 z-10"><Badge n={n} /></span>}
          </Link>
        )
      })}
      <button aria-label="Add a space" title="Add a space" onClick={add.open} className={`${tool} border border-dashed border-faint/60 text-muted hover:border-pencil hover:text-pencil-ink`}><Plus size={19} /></button>
      {publicSpaces && <Link href="/discover" onClick={closeNav} aria-label="Find public spaces" title="Find public spaces" aria-current={path === '/discover' ? 'page' : undefined} className={`${tool} ${path === '/discover' ? 'bg-pencil text-on-pencil' : 'text-muted hover:bg-raised hover:text-chalk'}`}><Compass size={20} /></Link>}
      {isAdmin && <Link href="/admin" onClick={closeNav} aria-label="Hallway admin" title="Hallway admin" aria-current={path === '/admin' ? 'page' : undefined} className={`${tool} mt-auto ${path === '/admin' ? 'bg-pencil text-on-pencil' : 'text-muted hover:bg-raised hover:text-chalk'}`}><Shield size={19} /></Link>}
      {add.anchor && (
        <Menu anchor={new DOMRect(add.anchor.left, add.anchor.top, 230, add.anchor.height)} onClose={add.close} items={[
          { label: 'Create a space', icon: <Plus size={16} />, run: () => openModal({ type: 'create-space' }) },
          { label: 'Join with an invite', icon: <UserPlus size={16} />, run: () => openModal({ type: 'join-space' }) },
        ]} />
      )}
    </nav>
  )
}

const rowClass = (active: boolean, strong: boolean) => `flex w-full items-center gap-2.5 rounded-xl px-2 text-left transition-colors ${active ? 'bg-raised text-chalk' : strong ? 'text-chalk hover:bg-raised/60' : 'text-muted hover:bg-raised/60 hover:text-chalk'}`

export function HomeSidebar() {
  const [path] = useLocation()
  const dms = useStore((s) => s.dms)
  const incoming = useStore((s) => s.friends.incoming.length)
  return (
    <>
      <div className="flex h-14 shrink-0 items-center justify-between pl-4 pr-2">
        <h2 className="text-lg">Hallway</h2>
        <IconButton label="New chat" onClick={() => openModal({ type: 'new-chat' })}><PenSquare size={18} /></IconButton>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        <Link href="/friends" onClick={closeNav} aria-current={path === '/friends' ? 'page' : undefined} className={`${rowClass(path === '/friends' || path === '/', incoming > 0)} h-11 font-medium`}>
          <span className="grid w-9 place-items-center"><Users size={20} /></span>
          <span className="flex-1">Friends</span>
          <Badge n={incoming} />
        </Link>
        <h3 className="px-2 pb-1 pt-4 font-sans text-xs font-semibold text-muted">Conversations</h3>
        {dms.map((c) => <DmRow key={c.id} c={c} active={path === `/c/${c.id}`} />)}
        {!dms.length && <p className="px-2 py-1 text-sm text-muted">Chats with your friends show up here.</p>}
      </div>
    </>
  )
}

function DmRow({ c, active }: { c: Channel; active: boolean }) {
  const me = useStore((s) => s.me.id)
  const users = useStore((s) => s.users)
  const other = c.kind === 'dm' ? c.memberIds.find((id) => id !== me) : undefined
  const status = useStore((s) => (other ? s.presence[other] : undefined))
  const inCall = useStore((s) => !!s.calls[c.id])
  const title = channelTitle(c, users, me)
  const loud = c.unread > 0 && !c.muted
  return (
    <Link href={`/c/${c.id}`} onClick={closeNav} aria-current={active ? 'page' : undefined} className={`${rowClass(active, loud)} h-12 ${c.muted ? 'opacity-60' : ''}`}>
      {other ? <UserAvatar id={other} size={36} withStatus /> : (
        <span className="relative h-9 w-9 shrink-0">
          {c.memberIds.filter((id) => id !== me).slice(0, 2).map((id, i) => <Avatar key={id} user={users[id]} size={24} className={i ? '!absolute bottom-0 right-0 rounded-[34%] ring-2 ring-side' : '!absolute left-0 top-0'} />)}
        </span>
      )}
      <span className="min-w-0 flex-1 leading-tight">
        <span className={`block truncate ${loud ? 'font-semibold' : 'font-medium'}`}>{title}</span>
        <span className="block truncate text-xs text-faint">{inCall ? <span className="text-go">In a call</span> : other ? presenceText(status) : `${c.memberIds.length} people`}</span>
      </span>
      <Badge n={c.unread} quiet={c.muted} />
    </Link>
  )
}

export function SpaceSidebar({ space }: { space: Space }) {
  const [path, go] = useLocation()
  const menu = useAnchor()
  const reports = useStore((s) => s.openReports[space.id] ?? 0)
  const staff = space.myRole !== 'member'
  const admin = space.myRole === 'admin' || space.myRole === 'owner'
  const leaveSpace = () => openModal({ type: 'confirm', title: `Leave ${space.name}?`, body: space.isPublic ? 'You can join again whenever you like.' : 'You’ll need a new invite to come back.', action: 'Leave space', danger: true, run: async () => { await api.post(`/spaces/${space.id}/leave`); go('/') } })
  const group = (kind: 'text' | 'voice', label: string) => (
    <section>
      <div className="flex items-center justify-between pb-1 pl-2 pt-4">
        <h3 className="font-sans text-xs font-semibold text-muted">{label}</h3>
        {admin && <IconButton label={kind === 'text' ? 'New channel' : 'New voice room'} className="h-6 w-6" onClick={() => openModal({ type: 'channel', spaceId: space.id, kind })}><Plus size={15} /></IconButton>}
      </div>
      {space.channels.filter((c) => c.kind === kind).map((c) => kind === 'text' ? <TextRow key={c.id} c={c} active={path === `/s/${space.id}/${c.id}`} admin={admin} /> : <VoiceRow key={c.id} c={c} active={path === `/s/${space.id}/${c.id}`} admin={admin} />)}
    </section>
  )
  return (
    <>
      <button onClick={menu.open} aria-haspopup="menu" className="flex h-14 shrink-0 items-center gap-2 px-4 text-left hover:bg-raised/60">
        <h2 className="min-w-0 flex-1 truncate text-lg">{space.name}</h2>
        {reports > 0 && <Badge n={reports} />}
        <ChevronDown size={18} className="shrink-0 text-muted" />
      </button>
      {menu.anchor && (
        <Menu anchor={menu.anchor} onClose={menu.close} items={[
          (space.perms.invite || staff) && { label: 'Invite people', icon: <UserPlus size={16} />, run: () => openModal({ type: 'invite', spaceId: space.id }) },
          staff && { label: reports ? `Manage space (${reports} new)` : 'Manage space', icon: <Settings size={16} />, run: () => openModal({ type: 'space-settings', spaceId: space.id, tab: reports ? 'reports' : undefined }) },
          space.myRole !== 'owner' && { label: 'Leave space', icon: <LogOut size={16} />, danger: true, run: leaveSpace },
        ]} />
      )}
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        {group('text', 'Channels')}
        {group('voice', 'Voice rooms')}
      </div>
    </>
  )
}

const EditChannel = ({ c }: { c: Channel }) => (
  <button aria-label={`Edit ${c.name}`} title="Edit" onClick={(e) => (e.preventDefault(), e.stopPropagation(), openModal({ type: 'channel', spaceId: c.spaceId!, channel: c }))} className="hidden h-6 w-6 shrink-0 place-items-center rounded-lg text-muted hover:text-chalk focus-visible:grid group-hover:grid">
    <Settings size={14} />
  </button>
)

function TextRow({ c, active, admin }: { c: Channel; active: boolean; admin: boolean }) {
  const loud = c.unread > 0 && !c.muted
  const Icon = c.staffOnly ? Shield : c.readOnly ? Megaphone : Hash
  return (
    <div className="group relative">
      <Link href={`/s/${c.spaceId}/${c.id}`} onClick={closeNav} aria-current={active ? 'page' : undefined} className={`${rowClass(active, loud)} h-9 pr-1.5 ${c.muted ? 'opacity-60' : ''}`}>
        <Icon size={17} className="shrink-0 opacity-70" />
        <span className={`flex-1 truncate ${loud ? 'font-semibold' : ''}`}>{c.name}</span>
        {c.mentions > 0 ? <Badge n={c.mentions} /> : loud && <span className="mr-1 h-2 w-2 rounded-full bg-pencil" aria-label="Unread" />}
        {admin && <EditChannel c={c} />}
      </Link>
    </div>
  )
}

function VoiceRow({ c, active, admin }: { c: Channel; active: boolean; admin: boolean }) {
  const [, go] = useLocation()
  const call = useStore((s) => s.calls[c.id])
  const users = useStore((s) => s.users)
  const speaking = useCall((s) => (s.channelId === c.id ? s.speaking : null))
  return (
    <div className="group">
      <Link href={`/s/${c.spaceId}/${c.id}`} onClick={closeNav} onDoubleClick={() => (go(`/s/${c.spaceId}/${c.id}`), void join(c.id))} aria-current={active ? 'page' : undefined} className={`${rowClass(active, !!call)} h-9 pr-1.5`}>
        <Volume2 size={17} className={`shrink-0 ${call ? 'text-go' : 'opacity-70'}`} />
        <span className="flex-1 truncate">{c.name}</span>
        {c.staffOnly && <Shield size={13} className="opacity-60" />}
        {admin && <EditChannel c={c} />}
      </Link>
      {call?.participants.map((p) => (
        <button key={p.userId} onClick={() => openModal({ type: 'profile', userId: p.userId, spaceId: c.spaceId! })} className="flex w-full items-center gap-2 rounded-lg py-1 pl-9 pr-2 text-left text-sm text-muted hover:bg-raised/60 hover:text-chalk">
          <span className={`rounded-[34%] ${speaking?.[p.userId] ? 'ring-2 ring-pencil' : ''}`}><UserAvatar id={p.userId} size={22} /></span>
          <span className="truncate">{users[p.userId]?.displayName ?? 'Someone'}</span>
        </button>
      ))}
    </div>
  )
}

export function MePanel() {
  const me = useStore((s) => s.me)
  const live = useStore((s) => s.live)
  const status = useStore((s) => s.presence[s.me.id]?.status ?? 'online')
  const menu = useAnchor()
  const set = (statusPref: string) => () => void attempt(() => api.patch('/me', { statusPref }))
  const shown = me.statusPref === 'invisible' ? 'offline' : me.statusPref === 'dnd' ? 'dnd' : status === 'idle' ? 'idle' : 'online'
  return (
    <div className="shrink-0">
      <CallDock />
      <div className="flex items-center gap-1 border-t border-line/70 p-2">
        <button onClick={menu.open} aria-haspopup="menu" aria-label="Your status" className="flex min-w-0 flex-1 items-center gap-2.5 rounded-xl p-1 text-left hover:bg-raised">
          <Avatar user={me} size={34} status={live === 'online' ? shown : 'offline'} />
          <span className="min-w-0 leading-tight">
            <span className="block truncate text-sm font-semibold">{me.displayName}</span>
            <span className="block truncate text-xs text-muted">{live !== 'online' ? 'Connecting…' : { online: 'Online', idle: 'Away', dnd: 'Do not disturb', offline: 'Appearing offline' }[shown]}</span>
          </span>
        </button>
        <IconButton label="Settings" onClick={() => openModal({ type: 'settings' })}><Settings size={19} /></IconButton>
      </div>
      {menu.anchor && (
        <Menu anchor={menu.anchor} side="above" onClose={menu.close} items={[
          { label: 'Online', icon: <StatusDot status="online" size={12} />, checked: me.statusPref === 'online', run: set('online') },
          { label: 'Do not disturb', icon: <StatusDot status="dnd" size={12} />, checked: me.statusPref === 'dnd', run: set('dnd') },
          { label: 'Appear offline', icon: <Moon size={13} />, checked: me.statusPref === 'invisible', run: set('invisible') },
        ]} />
      )}
    </div>
  )
}
