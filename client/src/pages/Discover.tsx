import { Search } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useLocation } from 'wouter'
import type { InvitePreview, PublicSpace, Space } from '../../../shared/types'
import { api } from '../lib/api'
import { until } from '../lib/format'
import { attempt, openModal, putSpace } from '../lib/store'
import { BackButton } from '../components/ChatView'
import { SpaceIcon } from '../components/Nav'
import { Button, Empty, FormError, Spinner, useAction, useLoad } from '../components/ui'

export const people = (n: number) => `${n} ${n === 1 ? 'member' : 'members'}`

export function Discover() {
  const [q, setQ] = useState('')
  const [asked, setAsked] = useState('')
  const [, go] = useLocation()
  const { data, error } = useLoad(() => api.get<PublicSpace[]>(`/discover?q=${encodeURIComponent(asked)}`), [asked])
  useEffect(() => {
    const t = setTimeout(() => setAsked(q.trim()), 250)
    return () => clearTimeout(t)
  }, [q])
  const enterSpace = async (s: PublicSpace) => {
    if (!s.joined) {
      const space = await attempt(() => api.post<Space>(`/spaces/${s.id}/join`))
      if (!space) return
      putSpace(space)
    }
    go(`/s/${s.id}`)
  }
  return (
    <div className="flex h-full flex-col">
      <header className="flex h-14 shrink-0 items-center gap-2 border-b border-line/70 px-2 sm:px-4"><BackButton /><h1 className="text-base">Public spaces</h1></header>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-3xl px-4 py-5">
          <div className="relative">
            <Search size={17} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
            <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search clubs, classes and groups" aria-label="Search public spaces" className="field pl-10" />
          </div>
          {error && <div className="mt-4"><FormError>{error}</FormError></div>}
          {!data && !error && <div className="grid place-items-center py-12"><Spinner /></div>}
          <ul className="mt-3 divide-y divide-line/60">
            {data?.map((s) => (
              <li key={s.id} className="flex items-center gap-4 px-1 py-3.5">
                <SpaceIcon space={s} size={48} />
                <div className="min-w-0 flex-1">
                  <h2 className="truncate text-base">{s.name}</h2>
                  <p className="line-clamp-2 text-sm text-muted">{s.description || 'No description yet.'}</p>
                  <p className="mt-0.5 text-xs text-faint">{people(s.memberCount)}</p>
                </div>
                <Button small tone={s.joined ? 'plain' : 'primary'} onClick={() => enterSpace(s)}>{s.joined ? 'Open' : 'Join'}</Button>
              </li>
            ))}
          </ul>
          {data?.length === 0 && (asked ? <Empty title={`Nothing matches “${asked}”`}>Try a shorter word.</Empty> : <Empty title="No public spaces yet" action={<Button tone="primary" onClick={() => openModal({ type: 'create-space' })}>Create a space</Button>}>Start one for your class, club or team and make it public.</Empty>)}
        </div>
      </div>
    </div>
  )
}

export function InvitePage({ code }: { code: string }) {
  const [, go] = useLocation()
  const { data, error } = useLoad(() => api.get<InvitePreview>(`/invites/${encodeURIComponent(code)}`), [code])
  const { busy, error: joinError, run } = useAction()
  const accept = () => run(async () => {
    const space = await api.post<Space>(`/invites/${encodeURIComponent(code)}/join`)
    putSpace(space)
    go(`/s/${space.id}`)
  })
  return (
    <div className="grid h-full place-items-center p-5">
      {error ? (
        <Empty title="This invite doesn’t work" action={<Button onClick={() => go('/')}>Go home</Button>}>{error}</Empty>
      ) : !data ? (
        <Spinner size={28} />
      ) : (
        <div className="flex max-w-sm flex-col items-center gap-3 text-center">
          <SpaceIcon space={data.space} size={84} />
          <h1 className="text-2xl">{data.space.name}</h1>
          {data.space.description && <p className="text-muted">{data.space.description}</p>}
          <p className="text-sm text-muted">{people(data.space.memberCount)}. This invite works for another {until(data.expiresAt)}.</p>
          <FormError>{joinError}</FormError>
          {data.alreadyMember ? <Button tone="primary" onClick={() => go(`/s/${data.space.id}`)}>Open space</Button> : <Button tone="primary" busy={busy} onClick={accept}>Join space</Button>}
        </div>
      )}
    </div>
  )
}
