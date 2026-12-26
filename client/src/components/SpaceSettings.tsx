import { useEffect, useState } from 'react'
import { useLocation } from 'wouter'
import type { Invite, PublicUser, Space } from '../../../shared/types'
import { api } from '../lib/api'
import { until } from '../lib/format'
import { addUsers, attempt, closeModal, loadMembers, openModal, toast, useStore } from '../lib/store'
import { AuditList } from '../pages/Admin'
import { SpaceIcon } from './Nav'
import { ReportList } from './Reports'
import { HuePicker, PicturePicker } from './Settings'
import { TabbedDialog } from './TabbedDialog'
import { Button, Field, FormError, Spinner, Toggle, useAction, useLoad, UserAvatar } from './ui'

export default function SpaceSettings({ spaceId, tab }: { spaceId: number; tab?: string }) {
  const space = useStore((s) => s.spaces.find((x) => x.id === spaceId))
  const gone = !space || space.myRole === 'member'
  useEffect(() => {
    if (gone) closeModal()
  }, [gone])
  if (!space || gone) return null
  const admin = space.myRole === 'owner' || space.myRole === 'admin'
  return (
    <TabbedDialog
      title={space.name}
      start={tab}
      tabs={[
        ...(admin ? ([['overview', 'Overview', () => <Overview space={space} />], ['permissions', 'Permissions', () => <Permissions space={space} />]] as [string, string, () => React.ReactNode][]) : []),
        ['members', 'Members', () => <Members space={space} />],
        ['reports', 'Reports', () => <ReportList path={`/spaces/${space.id}/reports`} spaceId={space.id} />],
        ['invites', 'Invites', () => <Invites space={space} />],
        ['bans', 'Bans', () => <Bans space={space} />],
        ['history', 'History', () => <AuditList path={`/spaces/${space.id}/audit`} />],
      ]}
    />
  )
}

function Overview({ space }: { space: Space }) {
  const allowPublic = useStore((s) => s.config.publicSpaces)
  const [form, setForm] = useState({ name: space.name, description: space.description, hue: space.hue, isPublic: space.isPublic })
  const [, go] = useLocation()
  const { busy, error, run } = useAction()
  return (
    <div className="space-y-5">
      <PicturePicker onPick={(b) => api.post(`/spaces/${space.id}/icon`, b)}><SpaceIcon space={{ ...space, ...form }} size={72} /></PicturePicker>
      <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), void run(async () => { await api.patch(`/spaces/${space.id}`, form); toast('Space saved.', 'success') }))}>
        <Field label="Name" required maxLength={40} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
        <Field label="Description" maxLength={200} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
        <div><p className="mb-2 text-sm font-medium">Door color</p><HuePicker value={form.hue} onChange={(hue) => setForm({ ...form, hue })} /></div>
        {allowPublic && <Toggle label="Public" hint="Anyone on Hallway can find and join this space." checked={form.isPublic} onChange={(isPublic) => setForm({ ...form, isPublic })} />}
        <FormError>{error}</FormError>
        <Button type="submit" tone="primary" busy={busy}>Save</Button>
      </form>
      {space.myRole === 'owner' && (
        <section className="border-t border-line pt-5">
          <h3>Delete this space</h3>
          <p className="mb-2 text-sm text-muted">Deletes every channel and message for all members.</p>
          <Button small tone="danger" onClick={() => openModal({ type: 'confirm', title: `Delete ${space.name}?`, body: 'Every channel and message is deleted for everyone. This can’t be undone.', action: 'Delete space', danger: true, run: async () => { await api.del(`/spaces/${space.id}`); go('/') } })}>Delete space</Button>
        </section>
      )}
    </div>
  )
}

function Permissions({ space }: { space: Space }) {
  const set = (perms: Partial<Space['perms']>) => void attempt(() => api.patch(`/spaces/${space.id}`, { perms }))
  return (
    <div>
      <p className="mb-2 text-muted">What regular members can do. Moderators and admins can always do these.</p>
      <div className="divide-y divide-line/60">
        <Toggle label="Invite people" checked={space.perms.invite} onChange={(invite) => set({ invite })} />
        <Toggle label="Share pictures and files" checked={space.perms.upload} onChange={(upload) => set({ upload })} />
        <Toggle label="Join voice rooms" checked={space.perms.voice} onChange={(voice) => set({ voice })} />
        <Toggle label="Use camera and screen sharing" checked={space.perms.video} onChange={(video) => set({ video })} />
      </div>
    </div>
  )
}

function Members({ space }: { space: Space }) {
  const members = useStore((s) => s.members[space.id])
  const users = useStore((s) => s.users)
  const [q, setQ] = useState('')
  useEffect(() => void loadMembers(space.id).catch(() => {}), [space.id])
  if (!members) return <div className="grid place-items-center py-10"><Spinner /></div>
  const rank = { owner: 0, admin: 1, moderator: 2, member: 3 }
  const list = members.filter((m) => `${users[m.userId]?.displayName} ${users[m.userId]?.username}`.toLowerCase().includes(q.toLowerCase())).sort((a, b) => rank[a.role] - rank[b.role])
  return (
    <div>
      <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a member" aria-label="Find a member" className="field mb-3" />
      <ul>
        {list.map((m) => (
          <li key={m.userId}>
            <button onClick={() => openModal({ type: 'profile', userId: m.userId, spaceId: space.id })} className="flex w-full items-center gap-3 rounded-xl px-2 py-1.5 text-left hover:bg-raised">
              <UserAvatar id={m.userId} size={34} withStatus />
              <span className="min-w-0 flex-1 truncate font-medium">{users[m.userId]?.displayName} <span className="font-normal text-muted">@{users[m.userId]?.username}</span></span>
              {m.timeoutUntil && <span className="text-sm text-eraser">Timeout</span>}
              {m.role !== 'member' && <span className="text-sm capitalize text-pencil-ink">{m.role}</span>}
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}

function Invites({ space }: { space: Space }) {
  const users = useStore((s) => s.users)
  const { data, error, reload } = useLoad(async () => {
    const r = await api.get<{ invites: Invite[]; users: PublicUser[] }>(`/spaces/${space.id}/invites`)
    addUsers(r.users)
    return r.invites
  }, [space.id])
  return (
    <div className="space-y-3">
      <Button small tone="primary" onClick={() => openModal({ type: 'invite', spaceId: space.id })}>New invite link</Button>
      <FormError>{error}</FormError>
      {data?.length === 0 && <p className="text-muted">No active invite links.</p>}
      <ul className="divide-y divide-line/60">
        {data?.map((i) => (
          <li key={i.code} className="flex items-center gap-3 py-2.5">
            <span className="min-w-0 flex-1">
              <span className="block truncate font-mono text-sm">{i.code}</span>
              <span className="text-sm text-muted">By {i.createdBy ? users[i.createdBy]?.displayName : 'someone who left'}, used {i.uses}{i.maxUses ? ` of ${i.maxUses}` : ''} times, {until(i.expiresAt)} left</span>
            </span>
            <Button small onClick={() => attempt(() => api.del(`/invites/${i.code}`)).then(reload)}>Turn off</Button>
          </li>
        ))}
      </ul>
    </div>
  )
}

function Bans({ space }: { space: Space }) {
  const users = useStore((s) => s.users)
  const { data, error, reload } = useLoad(async () => {
    const r = await api.get<{ bans: { userId: number }[]; users: PublicUser[] }>(`/spaces/${space.id}/bans`)
    addUsers(r.users)
    return r.bans
  }, [space.id])
  if (error) return <FormError>{error}</FormError>
  if (!data?.length) return <p className="text-muted">Nobody is banned from this space.</p>
  return (
    <ul>
      {data.map((b) => (
        <li key={b.userId} className="flex items-center gap-3 py-1.5">
          <UserAvatar id={b.userId} size={34} />
          <span className="flex-1 truncate">{users[b.userId]?.displayName} <span className="text-muted">@{users[b.userId]?.username}</span></span>
          <Button small onClick={() => attempt(() => api.del(`/spaces/${space.id}/bans/${b.userId}`)).then(reload)}>Unban</Button>
        </li>
      ))}
    </ul>
  )
}
