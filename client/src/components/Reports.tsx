import { useState } from 'react'
import type { Report } from '../../../shared/types'
import type { PublicUser } from '../../../shared/types'
import { api } from '../lib/api'
import { formatWhen } from '../lib/format'
import { addUsers, attempt, openModal, useStore } from '../lib/store'
import { Button, Empty, FormError, Spinner, useLoad } from './ui'

export const REASON_LABEL: Record<string, string> = {
  bullying: 'Bullying or harassment',
  spam: 'Spam',
  sexual: 'Sexual content',
  violence: 'Threats or violence',
  'self-harm': 'Someone may hurt themselves',
  privacy: 'Shares private information',
  impersonation: 'Pretending to be someone else',
  other: 'Something else',
}

export function ReportList({ path, admin, spaceId }: { path: string; admin?: boolean; spaceId?: number }) {
  const [all, setAll] = useState(false)
  const users = useStore((s) => s.users)
  const { data, error, reload } = useLoad(async () => {
    const r = await api.get<{ reports: Report[]; users: PublicUser[] }>(path)
    addUsers(r.users)
    useStore.setState((s) => ({ openReports: { ...s.openReports, [admin ? 'admin' : String(spaceId)]: 0 } }))
    return r.reports
  }, [path])
  if (error) return <FormError>{error}</FormError>
  if (!data) return <div className="grid place-items-center py-10"><Spinner /></div>
  const list = all ? data : data.filter((r) => r.status === 'open')
  const mark = (r: Report, status: Report['status']) => attempt(() => api.patch(`/reports/${r.id}`, { status })).then(reload)
  const name = (id: number | null) => (id ? `@${users[id]?.username ?? 'unknown'}` : 'a deleted account')
  return (
    <div>
      <label className="mb-3 flex items-center gap-2 text-sm text-muted">
        <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} className="h-4 w-4 accent-[rgb(var(--pencil))]" /> Show finished reports too
      </label>
      {!list.length && <Empty title="Nothing to review">Reports show up here when someone sends one.</Empty>}
      <ul className="space-y-3">
        {list.map((r) => (
          <li key={r.id} className="rounded-2xl bg-raised p-4">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h3 className="font-sans">{REASON_LABEL[r.reason] ?? r.reason}</h3>
              <span className="text-xs text-muted">{r.status !== 'open' && `${r.status === 'resolved' ? 'Resolved' : 'Dismissed'} by ${name(r.handledBy)} · `}{formatWhen(r.createdAt)}</span>
            </div>
            <p className="text-sm text-muted">About {name(r.targetId)}{admin && `, sent by ${name(r.reporterId)}`}{admin && (r.spaceName ? ` in ${r.spaceName}` : r.channelId ? ' in a private chat' : '')}</p>
            {r.snapshot && <blockquote className="mt-2 whitespace-pre-wrap rounded-xl bg-board px-3 py-2 text-sm" style={{ overflowWrap: 'anywhere' }}>{r.snapshot}</blockquote>}
            {r.details && <p className="mt-2 text-sm">“{r.details}”</p>}
            <div className="mt-3 flex flex-wrap gap-2">
              {r.status === 'open' ? (
                <>
                  <Button small tone="go" onClick={() => mark(r, 'resolved')}>Mark resolved</Button>
                  <Button small onClick={() => mark(r, 'dismissed')}>Dismiss</Button>
                </>
              ) : <Button small onClick={() => mark(r, 'open')}>Reopen</Button>}
              {r.messageId && <Button small onClick={() => attempt(() => api.del(admin ? `/admin/reports/${r.id}/message` : `/messages/${r.messageId}`), 'Message deleted.').then(reload)}>Delete message</Button>}
              {r.targetId && <Button small onClick={() => openModal({ type: 'profile', userId: r.targetId!, spaceId: r.spaceId ?? undefined })}>View profile</Button>}
            </div>
          </li>
        ))}
      </ul>
    </div>
  )
}
