import { Ban, Clock3, Copy, Crown, Download, Flag, MessageSquare, Phone, UserMinus, UserPlus, UserX, Video } from 'lucide-react'
import { lazy, Suspense, useEffect, useState } from 'react'
import { useLocation } from 'wouter'
import { ROLE_RANK, type Channel, type Invite, type Message, type PresenceInfo, type PublicUser, type Role, type Space, type UserProfile } from '../../../shared/types'
import { api, fileUrl } from '../lib/api'
import { join } from '../lib/call'
import { formatMonth, presenceText, until } from '../lib/format'
import { addUsers, attempt, closeModal, loadMembers, openDm, openModal, putSpace, refreshDm, toast, useStore, type Modal } from '../lib/store'
import { REASON_LABEL } from './Reports'
import { Avatar, Button, Dialog, Field, FormError, Select, Spinner, Toggle, useAction, useLoad, UserAvatar } from './ui'

// Opened rarely, so they load only when needed.
const Settings = lazy(() => import('./Settings'))
const SpaceSettings = lazy(() => import('./SpaceSettings'))

export function Modals() {
  const modals = useStore((s) => s.modals)
  return <>{modals.map((m, i) => <Suspense key={i} fallback={<div className="fixed inset-0 z-40 grid place-items-center bg-black/60"><Spinner size={28} /></div>}>{render(m)}</Suspense>)}</>
}

function render(m: Modal) {
  switch (m.type) {
    case 'settings': return <Settings tab={m.tab} />
    case 'space-settings': return <SpaceSettings spaceId={m.spaceId} tab={m.tab} />
    case 'create-space': return <CreateSpace />
    case 'join-space': return <JoinSpace />
    case 'new-chat': return <NewChat addTo={m.addTo} />
    case 'invite': return <InviteDialog spaceId={m.spaceId} />
    case 'profile': return <Profile key={m.userId} userId={m.userId} spaceId={m.spaceId} />
    case 'report': return <ReportDialog userId={m.userId} message={m.message} spaceId={m.spaceId} />
    case 'channel': return <ChannelDialog spaceId={m.spaceId} channel={m.channel} kind={m.kind} />
    case 'confirm': return <Confirm m={m} />
    case 'image': return <ImageView m={m} />
    case 'rename-group': return <RenameGroup channel={m.channel} />
  }
}

function Confirm({ m }: { m: Extract<Modal, { type: 'confirm' }> }) {
  const { busy, error, run } = useAction()
  return (
    <Dialog title={m.title} onClose={closeModal} footer={<><Button onClick={closeModal}>Cancel</Button><Button data-autofocus tone={m.danger ? 'danger' : 'primary'} busy={busy} onClick={async () => { if (await run(async () => { await m.run() })) closeModal() }}>{m.action}</Button></>}>
      <p className="text-muted">{m.body}</p>
      <div className="mt-3"><FormError>{error}</FormError></div>
    </Dialog>
  )
}

function ImageView({ m }: { m: Extract<Modal, { type: 'image' }> }) {
  return (
    <Dialog wide title={m.file.name} onClose={closeModal} footer={<a href={`${fileUrl(m.file.id)}?download`} download={m.file.name} className="inline-flex min-h-10 items-center gap-2 rounded-xl bg-raised px-4 font-medium hover:bg-hover"><Download size={16} /> Download</a>}>
      <img src={fileUrl(m.file.id)} alt={m.file.name} className="mx-auto max-h-[70vh] max-w-full rounded-xl object-contain" />
    </Dialog>
  )
}

function CreateSpace() {
  const [form, setForm] = useState({ name: '', description: '', isPublic: false })
  const allowPublic = useStore((s) => s.config.publicSpaces)
  const [, go] = useLocation()
  const { busy, error, run } = useAction()
  const submit = () => run(async () => {
    const space = await api.post<Space>('/spaces', form)
    putSpace(space)
    closeModal()
    go(`/s/${space.id}`)
    openModal({ type: 'invite', spaceId: space.id })
  })
  return (
    <Dialog title="Create a space" onClose={closeModal}>
      <p className="mb-4 text-muted">A space is a shared place with its own channels and voice rooms, for a class, club, team or friend group.</p>
      <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), void submit())}>
        <Field label="Name" autoFocus required maxLength={40} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Robotics club" />
        <Field label="Description" maxLength={200} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} placeholder="Optional" />
        {allowPublic && <Toggle label="Public" hint="Anyone on Hallway can find and join it. Otherwise people need an invite." checked={form.isPublic} onChange={(isPublic) => setForm({ ...form, isPublic })} />}
        <FormError>{error}</FormError>
        <Button type="submit" tone="primary" busy={busy} className="w-full">Create space</Button>
      </form>
    </Dialog>
  )
}

function JoinSpace() {
  const [link, setLink] = useState('')
  const [, go] = useLocation()
  const code = link.trim().split('/').filter(Boolean).pop()
  return (
    <Dialog title="Join with an invite" onClose={closeModal}>
      <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), code && (closeModal(), useStore.setState({ navOpen: false }), go(`/invite/${encodeURIComponent(code)}`)))}>
        <Field label="Invite link or code" autoFocus required value={link} onChange={(e) => setLink(e.target.value)} placeholder={`${location.origin}/invite/…`} />
        <Button type="submit" tone="primary" className="w-full" disabled={!code}>Continue</Button>
      </form>
    </Dialog>
  )
}

function NewChat({ addTo }: { addTo?: number }) {
  const friends = useStore((s) => s.friends.friends)
  const users = useStore((s) => s.users)
  const group = useStore((s) => s.dms.find((c) => c.id === addTo))
  const [picked, setPicked] = useState<number[]>([])
  const [name, setName] = useState('')
  const [q, setQ] = useState('')
  const [, go] = useLocation()
  const { busy, error, run } = useAction()
  const room = 12 - (group?.memberIds.length ?? 1)
  const list = friends
    .filter((id) => !group?.memberIds.includes(id))
    .filter((id) => `${users[id]?.displayName} ${users[id]?.username}`.toLowerCase().includes(q.toLowerCase()))
    .sort((a, b) => (users[a]?.displayName ?? '').localeCompare(users[b]?.displayName ?? ''))
  const submit = () => run(async () => {
    if (group) await api.post(`/group-chats/${group.id}/members`, { userIds: picked })
    else if (picked.length === 1) {
      const id = await openDm(picked[0])
      if (id) go(`/c/${id}`)
    } else {
      const r = await api.post<{ channel: Channel }>('/group-chats', { name, userIds: picked })
      await refreshDm(r.channel.id)
      go(`/c/${r.channel.id}`)
    }
    useStore.setState({ navOpen: false })
    closeModal()
  })
  return (
    <Dialog title={group ? 'Add people' : 'New chat'} onClose={closeModal} footer={<Button tone="primary" busy={busy} disabled={!picked.length} onClick={submit}>{group ? 'Add to group' : picked.length > 1 ? 'Create group chat' : 'Start chat'}</Button>}>
      {!friends.length ? <p className="py-6 text-center text-muted">Add some friends first, then you can chat with them here.</p> : (
        <div className="space-y-3">
          <input data-autofocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a friend" aria-label="Find a friend" className="field" />
          {!group && picked.length > 1 && <Field label="Group name" maxLength={60} value={name} onChange={(e) => setName(e.target.value)} placeholder="Optional" />}
          <FormError>{error}</FormError>
          <ul className="max-h-72 overflow-y-auto">
            {list.map((id) => {
              const on = picked.includes(id)
              return (
                <li key={id}>
                  <label className="flex cursor-pointer items-center gap-3 rounded-xl px-2 py-1.5 hover:bg-raised">
                    <UserAvatar id={id} size={34} withStatus />
                    <span className="min-w-0 flex-1 truncate font-medium">{users[id]?.displayName} <span className="font-normal text-muted">@{users[id]?.username}</span></span>
                    <input type="checkbox" checked={on} disabled={!on && picked.length >= room} onChange={() => setPicked(on ? picked.filter((x) => x !== id) : [...picked, id])} className="h-4 w-4 accent-[rgb(var(--pencil))]" />
                  </label>
                </li>
              )
            })}
            {!list.length && <li className="py-4 text-center text-muted">{group && !q ? 'All your friends are already here.' : 'No friends match that.'}</li>}
          </ul>
        </div>
      )}
    </Dialog>
  )
}

function RenameGroup({ channel }: { channel: Channel }) {
  const [name, setName] = useState(channel.name)
  const { busy, error, run } = useAction()
  return (
    <Dialog title="Rename group" onClose={closeModal}>
      <form className="space-y-4" onSubmit={async (e) => { e.preventDefault(); if (await run(() => api.patch(`/group-chats/${channel.id}`, { name }))) closeModal() }}>
        <Field label="Group name" autoFocus maxLength={60} value={name} onChange={(e) => setName(e.target.value)} hint="Leave it empty to show everyone’s names." />
        <FormError>{error}</FormError>
        <Button type="submit" tone="primary" busy={busy} className="w-full">Save</Button>
      </form>
    </Dialog>
  )
}

function InviteDialog({ spaceId }: { spaceId: number }) {
  const space = useStore((s) => s.spaces.find((x) => x.id === spaceId))
  const [hours, setHours] = useState('24')
  const [uses, setUses] = useState('')
  const [invite, setInvite] = useState<Invite | null>(null)
  const { busy, error, run } = useAction()
  const make = () => run(async () => setInvite(await api.post<Invite>(`/spaces/${spaceId}/invites`, { hours: Number(hours), maxUses: uses ? Number(uses) : null })))
  const url = invite && `${location.origin}/invite/${invite.code}`
  return (
    <Dialog title={`Invite people to ${space?.name ?? 'this space'}`} onClose={closeModal}>
      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-3">
          <Select label="Expires after" value={hours} onChange={(v) => (setHours(v), setInvite(null))} options={[['1', '1 hour'], ['24', '1 day'], ['168', '7 days'], ['720', '30 days']]} />
          <Select label="Can be used" value={uses} onChange={(v) => (setUses(v), setInvite(null))} options={[['', 'Any number of times'], ['1', 'Once'], ['5', '5 times'], ['30', '30 times']]} />
        </div>
        <FormError>{error}</FormError>
        {url ? (
          <div>
            <div className="flex gap-2">
              <input readOnly value={url} aria-label="Invite link" onFocus={(e) => e.target.select()} className="field" />
              <Button tone="primary" onClick={() => navigator.clipboard?.writeText(url).then(() => toast('Invite link copied.', 'success'), () => toast('Select the link and copy it yourself.'))}><Copy size={16} /> Copy</Button>
            </div>
            <p className="mt-1.5 text-sm text-muted">Works for {until(invite.expiresAt)}. Only share it with people you know.</p>
          </div>
        ) : <Button tone="primary" className="w-full" busy={busy} onClick={make}>Create invite link</Button>}
      </div>
    </Dialog>
  )
}

function ChannelDialog({ spaceId, channel, kind = 'text' }: { spaceId: number; channel?: Channel; kind?: 'text' | 'voice' }) {
  const voice = (channel?.kind ?? kind) === 'voice'
  const [form, setForm] = useState({ name: channel?.name ?? '', topic: channel?.topic ?? '', readOnly: channel?.readOnly ?? false, staffOnly: channel?.staffOnly ?? false })
  const { busy, error, run } = useAction()
  const word = voice ? 'voice room' : 'channel'
  const save = () => run(async () => { channel ? await api.patch(`/space-channels/${channel.id}`, form) : await api.post(`/spaces/${spaceId}/channels`, { ...form, kind }) })
  return (
    <Dialog title={channel ? `Edit ${word}` : `New ${word}`} onClose={closeModal}>
      <form className="space-y-3" onSubmit={async (e) => { e.preventDefault(); if (await save()) closeModal() }}>
        <Field label="Name" autoFocus required maxLength={30} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder={voice ? 'Study room' : 'project-ideas'} />
        {!voice && <Field label="Topic" maxLength={200} value={form.topic} onChange={(e) => setForm({ ...form, topic: e.target.value })} placeholder="Optional" />}
        {!voice && <Toggle label="Announcements only" hint="Everyone reads, only moderators post." checked={form.readOnly} onChange={(readOnly) => setForm({ ...form, readOnly })} />}
        <Toggle label="Moderators only" hint={`Members don’t see this ${word}.`} checked={form.staffOnly} onChange={(staffOnly) => setForm({ ...form, staffOnly })} />
        <FormError>{error}</FormError>
        <div className="flex gap-2 pt-1">
          {channel && <Button tone="ghost" className="!text-eraser" onClick={() => openModal({ type: 'confirm', title: `Delete ${channel.name}?`, body: voice ? 'Anyone inside is disconnected.' : 'All messages in it are deleted too. This can’t be undone.', action: `Delete ${word}`, danger: true, run: async () => { await api.del(`/space-channels/${channel.id}`); closeModal() } })}>Delete</Button>}
          <Button type="submit" tone="primary" busy={busy} className="flex-1">{channel ? 'Save' : `Create ${word}`}</Button>
        </div>
      </form>
    </Dialog>
  )
}

function ReportDialog({ userId, message, spaceId }: { userId: number; message?: Message; spaceId?: number }) {
  const user = useStore((s) => s.users[userId])
  const blocked = useStore((s) => s.friends.blocked.includes(userId))
  const [reason, setReason] = useState('')
  const [details, setDetails] = useState('')
  const [block, setBlock] = useState(false)
  const [sent, setSent] = useState(false)
  const { busy, error, run } = useAction()
  const submit = () => run(async () => {
    await api.post('/reports', { messageId: message?.id, userId, spaceId, reason, details })
    if (block) await api.put(`/blocks/${userId}`)
    setSent(true)
  })
  if (sent) {
    return (
      <Dialog title="Thanks for telling us" onClose={closeModal} footer={<Button tone="primary" onClick={closeModal}>Done</Button>}>
        <p className="text-muted">A moderator will look at it. {user?.displayName} isn’t told who sent the report.</p>
        {(reason === 'self-harm' || reason === 'violence') && <p className="mt-3 rounded-xl bg-pencil/15 px-4 py-3">Reports aren’t answered right away. If someone may be in danger now, tell an adult you trust or call your local emergency number.</p>}
      </Dialog>
    )
  }
  return (
    <Dialog title={message ? 'Report this message' : `Report ${user?.displayName}`} onClose={closeModal}>
      <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), void submit())}>
        {message && <blockquote className="line-clamp-4 rounded-xl bg-raised px-3 py-2 text-sm">{message.content || 'A shared file'}</blockquote>}
        <fieldset>
          <legend className="mb-1 text-sm font-medium">What’s wrong?</legend>
          {Object.entries(REASON_LABEL).map(([v, label]) => (
            <label key={v} className="flex cursor-pointer items-center gap-2.5 rounded-lg px-1 py-1.5 hover:bg-raised">
              <input type="radio" name="reason" value={v} checked={reason === v} onChange={() => setReason(v)} className="h-4 w-4 accent-[rgb(var(--pencil))]" /> {label}
            </label>
          ))}
        </fieldset>
        <div>
          <label htmlFor="details" className="mb-1 block text-sm font-medium">Anything else we should know?</label>
          <textarea id="details" rows={2} maxLength={1000} value={details} onChange={(e) => setDetails(e.target.value)} placeholder="Optional" className="field resize-none" />
        </div>
        {!blocked && <Toggle label={`Also block ${user?.displayName}`} hint="They can’t message or call you." checked={block} onChange={setBlock} />}
        <FormError>{error}</FormError>
        <Button type="submit" tone="danger" disabled={!reason} busy={busy} className="w-full">Send report</Button>
      </form>
    </Dialog>
  )
}

const ROLES: [Role, string][] = [['admin', 'Admin'], ['moderator', 'Moderator'], ['member', 'Member']]

function Profile({ userId, spaceId }: { userId: number; spaceId?: number }) {
  const me = useStore((s) => s.me)
  const f = useStore((s) => s.friends)
  const live = useStore((s) => s.users[userId])
  const presence = useStore((s) => s.presence[userId])
  const space = useStore((s) => s.spaces.find((x) => x.id === spaceId))
  const member = useStore((s) => (spaceId ? s.members[spaceId]?.find((m) => m.userId === userId) : undefined))
  const [, go] = useLocation()
  const { data, error } = useLoad(async () => {
    const r = await api.get<{ profile: UserProfile; presence: PresenceInfo }>(`/users/${userId}`)
    addUsers([r.profile as PublicUser], { [userId]: r.presence })
    return r.profile
  }, [userId])
  const staff = !!space && space.myRole !== 'member'
  useEffect(() => {
    if (staff && !member) void loadMembers(space.id).catch(() => {})
  }, [])

  const user = live ?? data
  const mine = userId === me.id
  const isFriend = f.friends.includes(userId)
  const isBlocked = f.blocked.includes(userId)
  const canAct = !!space && !!member && staff && !mine && ROLE_RANK[space.myRole] > ROLE_RANK[member.role]
  const canRole = canAct && ROLE_RANK[space!.myRole] >= ROLE_RANK.admin
  const base = `/spaces/${spaceId}/members/${userId}`

  const open = async (call?: { camera: boolean }) => {
    const c = await openDm(userId)
    if (!c) return
    closeModal()
    useStore.setState({ navOpen: false })
    go(`/c/${c}`)
    if (call) void join(c, call)
  }
  const ask = (title: string, body: string, action: string, run: () => Promise<unknown>) => openModal({ type: 'confirm', title, body, action, danger: true, run })
  const name = user?.displayName ?? 'this person'

  return (
    <Dialog title="Profile" onClose={closeModal}>
      {error && !user ? <FormError>{error}</FormError> : !user ? <div className="grid place-items-center py-10"><Spinner /></div> : (
        <div className="space-y-5">
          <div className="flex items-center gap-4">
            <Avatar user={user} size={84} status={presence?.status ?? 'offline'} />
            <div className="min-w-0">
              <h3 className="truncate text-2xl">{user.displayName}</h3>
              <p className="truncate text-muted">@{user.username}</p>
              <p className="text-sm text-muted">{presenceText(presence)}</p>
            </div>
          </div>
          {data?.bio && <p style={{ overflowWrap: 'anywhere' }} className="whitespace-pre-wrap">{data.bio}</p>}
          {data && (
            <p className="text-sm text-muted">
              On Hallway since {formatMonth(data.createdAt)}.
              {data.mutualFriends > 0 && ` ${data.mutualFriends} ${data.mutualFriends === 1 ? 'friend' : 'friends'} in common.`}
              {data.mutualSpaces.length > 0 && ` You’re both in ${data.mutualSpaces.slice(0, 3).map((s) => s.name).join(', ')}${data.mutualSpaces.length > 3 ? ' and more' : ''}.`}
            </p>
          )}
          {mine ? <Button className="w-full" onClick={() => (closeModal(), openModal({ type: 'settings' }))}>Edit profile</Button> : (
            <>
              {!isBlocked && (
                <div className="flex flex-wrap gap-2">
                  {isFriend ? (
                    <>
                      <Button tone="primary" onClick={() => open()}><MessageSquare size={17} /> Message</Button>
                      <Button onClick={() => open({ camera: false })}><Phone size={16} /> Call</Button>
                      <Button onClick={() => open({ camera: true })}><Video size={18} /> Video</Button>
                    </>
                  ) : f.incoming.includes(userId) ? (
                    <Button tone="go" onClick={() => attempt(() => api.post(`/friends/${userId}/accept`))}><UserPlus size={17} /> Accept friend request</Button>
                  ) : f.outgoing.includes(userId) ? (
                    <Button onClick={() => attempt(() => api.del(`/friends/${userId}`))}>Cancel friend request</Button>
                  ) : (
                    <>
                      <Button tone="primary" onClick={() => attempt(() => api.post('/friends', { userId }), 'Friend request sent.')}><UserPlus size={17} /> Add friend</Button>
                      <Button onClick={() => open()}><MessageSquare size={17} /> Message</Button>
                    </>
                  )}
                </div>
              )}

              {canAct && (
                <section className="space-y-3 rounded-2xl bg-raised p-4">
                  <h4 className="font-display font-semibold">In {space!.name}</h4>
                  {canRole && <Select label="Role" value={member!.role} onChange={(role) => attempt(() => api.patch(base, { role }), 'Role changed.')} options={ROLES.filter(([r]) => ROLE_RANK[r] < ROLE_RANK[space!.myRole])} hint={member!.role === 'admin' ? 'Admins manage channels, settings and members.' : 'Moderators delete messages, give timeouts and handle reports.'} />}
                  <Select label="Timeout" value="" onChange={(v) => v && attempt(() => api.patch(base, { timeoutMinutes: Number(v) }))} options={[['', member!.timeoutUntil ? `Active for another ${until(member!.timeoutUntil)}` : 'None'], ...(member!.timeoutUntil ? [['0', 'End timeout now'] as [string, string]] : []), ['5', '5 minutes'], ['60', '1 hour'], ['1440', '1 day'], ['10080', '1 week']]} hint="They can read but not write or join voice rooms." />
                  <div className="flex flex-wrap gap-2">
                    <Button small className="bg-board" onClick={() => ask(`Remove ${name}?`, 'They can come back with a new invite.', 'Remove', async () => { await api.del(base); closeModal() })}><UserX size={15} /> Remove</Button>
                    <Button small className="bg-board" onClick={() => ask(`Ban ${name}?`, 'They are removed and can’t come back, even with an invite.', 'Ban', async () => { await api.put(`/spaces/${spaceId}/bans/${userId}`); closeModal() })}><Ban size={15} /> Ban</Button>
                    {space!.myRole === 'owner' && <Button small className="bg-board" onClick={() => ask(`Make ${name} the owner?`, `${space!.name} will belong to them, and you become an admin. Only they can undo this.`, 'Hand over space', () => api.patch(base, { role: 'owner' }))}><Crown size={15} /> Make owner</Button>}
                  </div>
                </section>
              )}
              {!canAct && member?.timeoutUntil && staff && <p className="flex items-center gap-2 text-sm text-muted"><Clock3 size={15} /> Timeout for another {until(member.timeoutUntil)}</p>}

              <div className="flex flex-wrap gap-2 border-t border-line pt-4">
                {isFriend && <Button small tone="ghost" onClick={() => ask(`Remove ${name} from your friends?`, 'Your messages stay, but you can’t write to each other until you’re friends again.', 'Remove friend', () => api.del(`/friends/${userId}`))}><UserMinus size={15} /> Remove friend</Button>}
                {isBlocked ? <Button small onClick={() => attempt(() => api.del(`/blocks/${userId}`), 'Unblocked.')}>Unblock</Button> : <Button small tone="ghost" onClick={() => ask(`Block ${name}?`, 'They can’t message, call or add you, and their messages in groups are hidden. They aren’t told.', 'Block', () => api.put(`/blocks/${userId}`))}><Ban size={15} /> Block</Button>}
                <Button small tone="ghost" onClick={() => openModal({ type: 'report', userId, spaceId })}><Flag size={15} /> Report</Button>
              </div>
            </>
          )}
        </div>
      )}
    </Dialog>
  )
}
