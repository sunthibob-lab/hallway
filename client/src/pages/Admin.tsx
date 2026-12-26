import { useEffect, useState } from 'react'
import type { AuditEntry, PublicUser } from '../../../shared/types'
import { api } from '../lib/api'
import { formatMonth, formatWhen } from '../lib/format'
import { addUsers, attempt, openModal, useStore } from '../lib/store'
import { BackButton } from '../components/ChatView'
import { ReportList } from '../components/Reports'
import { Avatar, Button, Dialog, FormError, Spinner, useLoad } from '../components/ui'

interface AdminUser extends PublicUser {
  suspended: boolean
  isAdmin: boolean
  createdAt: string
  reports: number
}
type Tab = 'reports' | 'people' | 'log'

export function Admin() {
  const [tab, setTab] = useState<Tab>('reports')
  const { data } = useLoad(() => api.get<Record<'users' | 'active' | 'messages' | 'spaces' | 'reports' | 'connected', number>>('/admin/overview'), [tab])
  return (
    <div className="flex h-full flex-col">
      <header className="flex h-14 shrink-0 items-center gap-2 border-b border-line/70 px-2 sm:px-4">
        <BackButton />
        <h1 className="mr-2 text-base">Admin</h1>
        {([['reports', 'Reports'], ['people', 'People'], ['log', 'History']] as const).map(([id, label]) => (
          <button key={id} aria-pressed={tab === id} onClick={() => setTab(id)} className={`rounded-xl px-3 py-1.5 text-sm font-medium ${tab === id ? 'bg-raised' : 'text-muted hover:text-chalk'}`}>{label}</button>
        ))}
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-3xl px-4 py-5">
          {data && (
            <p className="mb-5 text-sm text-muted">
              <b className="text-chalk">{data.connected}</b> connected now, <b className="text-chalk">{data.active}</b> of {data.users} accounts active this week, {data.messages} messages today, {data.spaces} spaces, <b className="text-chalk">{data.reports}</b> open reports.
            </p>
          )}
          {tab === 'reports' ? <ReportList path="/admin/reports" admin /> : tab === 'people' ? <People /> : <AuditList path="/admin/audit" />}
        </div>
      </div>
    </div>
  )
}

function People() {
  const [q, setQ] = useState('')
  const [asked, setAsked] = useState('')
  const [key, setKey] = useState<{ user: AdminUser; value: string } | null>(null)
  const { data, error, reload } = useLoad(() => api.get<AdminUser[]>(`/admin/users?q=${encodeURIComponent(asked)}`), [asked])
  useEffect(() => {
    const t = setTimeout(() => setAsked(q), 250)
    return () => clearTimeout(t)
  }, [q])
  const suspend = (u: AdminUser) => openModal({
    type: 'confirm',
    title: u.suspended ? `Let @${u.username} back in?` : `Suspend @${u.username}?`,
    body: u.suspended ? 'They can log in again right away.' : 'They are logged out everywhere and can’t log in until you undo this.',
    action: u.suspended ? 'End suspension' : 'Suspend account',
    danger: !u.suspended,
    run: async () => { await api.put(`/admin/users/${u.id}/suspended`, { suspended: !u.suspended }); reload() },
  })
  const issue = (u: AdminUser) => openModal({
    type: 'confirm',
    title: `New recovery key for @${u.username}?`,
    body: 'Only do this after checking in person that the account is theirs. Whoever has the key can take over the account. Their old key stops working.',
    action: 'Create key',
    run: async () => { const r = await attempt(() => api.post<{ recoveryKey: string }>(`/admin/users/${u.id}/recovery-key`)); if (r) setKey({ user: u, value: r.recoveryKey }) },
  })
  return (
    <>
      <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a username" aria-label="Find a username" className="field" />
      {error && <FormError>{error}</FormError>}
      {!data && !error && <div className="grid place-items-center py-10"><Spinner /></div>}
      <ul className="mt-3 divide-y divide-line/60">
        {data?.map((u) => (
          <li key={u.id} className="flex flex-wrap items-center gap-3 py-3">
            <Avatar user={u} size={38} />
            <div className="min-w-40 flex-1 leading-tight">
              <p className="font-medium">{u.displayName} <span className="text-sm text-muted">@{u.username}</span></p>
              <p className="text-sm text-muted">{u.isAdmin ? 'Administrator' : `Joined ${formatMonth(u.createdAt)}, ${u.reports} ${u.reports === 1 ? 'report' : 'reports'}`}{u.suspended && <span className="text-eraser"> · Suspended</span>}</p>
            </div>
            {!u.isAdmin && <><Button small onClick={() => issue(u)}>New recovery key</Button><Button small tone={u.suspended ? 'go' : 'danger'} onClick={() => suspend(u)}>{u.suspended ? 'End suspension' : 'Suspend'}</Button></>}
          </li>
        ))}
      </ul>
      {key && (
        <Dialog title={`Recovery key for @${key.user.username}`} onClose={() => setKey(null)}>
          <p className="text-muted">Give this to them privately. They use it on the “Forgot your password?” page, and get a fresh key right after.</p>
          <p className="mt-3 select-all rounded-2xl bg-wall px-3 py-4 text-center font-mono text-lg font-semibold">{key.value}</p>
        </Dialog>
      )}
    </>
  )
}

export function AuditList({ path }: { path: string }) {
  const users = useStore((s) => s.users)
  const { data, error } = useLoad(async () => {
    const r = await api.get<{ entries: AuditEntry[]; users: PublicUser[] }>(path)
    addUsers(r.users)
    return r.entries
  }, [path])
  if (error) return <FormError>{error}</FormError>
  if (!data) return <div className="grid place-items-center py-10"><Spinner /></div>
  if (!data.length) return <p className="py-6 text-center text-muted">Moderator actions are listed here.</p>
  return (
    <ul className="divide-y divide-line/60">
      {data.map((e) => (
        <li key={e.id} className="flex flex-wrap items-baseline justify-between gap-x-4 py-2.5">
          <span><b className="font-medium">{e.actorId ? (users[e.actorId]?.displayName ?? 'Someone') : 'Someone'}</b> {e.action} <span className="text-muted">{e.target}</span></span>
          <time className="text-sm text-faint">{formatWhen(e.createdAt)}</time>
        </li>
      ))}
    </ul>
  )
}
