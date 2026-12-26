import { ArrowDown } from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Channel, Message } from '../../../shared/types'
import { formatDay, sameDay } from '../lib/format'
import { loadAround, loadLatest, loadNewer, loadOlder, markSeen, openThread, useStore, type Thread } from '../lib/store'
import { MessageItem, PendingItem } from './MessageItem'
import { Button, Spinner, UserAvatar } from './ui'

const FIVE_MIN = 300_000
const continues = (a: Message | undefined, b: { authorId: number; createdAt: string }) =>
  !!a && a.type === 'text' && a.authorId === b.authorId && Date.parse(b.createdAt) - Date.parse(a.createdAt) < FIVE_MIN && sameDay(a.createdAt, b.createdAt)

const nothing: Thread | undefined = undefined

export function MessageList({ channel, intro, canModerate, canReact, onReply, editing, onEdit, jumpTo }: {
  channel: Channel
  intro: React.ReactNode
  canModerate: boolean
  canReact: boolean
  onReply: (m: Message) => void
  editing: number | null
  onEdit: (id: number | null) => void
  jumpTo: { id: number; key: number } | null
}) {
  const thread = useStore((s) => s.threads[channel.id] ?? nothing)
  const me = useStore((s) => s.me.id)
  const nearBottom = useStore((s) => s.nearBottom)
  const scroller = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  /** First visible message before older ones were added, to keep the view still. */
  const hold = useRef<{ id: string; top: number } | null>(null)
  const [glow, setGlow] = useState<number | null>(null)
  const messages = thread?.messages ?? []
  const newest = messages.at(-1)

  useEffect(() => {
    stick.current = true
    useStore.setState({ activeChannel: channel.id, nearBottom: true })
    void openThread(channel.id)
    return () => useStore.setState((s) => (s.activeChannel === channel.id ? { activeChannel: null } : {}))
  }, [channel.id])

  const jump = useCallback(async (id: number) => {
    if (!document.getElementById(`m${id}`)) await loadAround(channel.id, id)
    stick.current = false
    requestAnimationFrame(() => {
      const el = document.getElementById(`m${id}`)
      if (!el) return
      el.scrollIntoView({ block: 'center' })
      setGlow(id)
      setTimeout(() => setGlow((g) => (g === id ? null : g)), 1800)
    })
  }, [channel.id])
  useEffect(() => {
    if (jumpTo) void jump(jumpTo.id)
  }, [jumpTo, jump])

  // Stay at the bottom when messages arrive or pictures load, unless the person scrolled up.
  const toBottom = useCallback(() => {
    const el = scroller.current
    if (el) el.scrollTop = el.scrollHeight
  }, [])
  useLayoutEffect(() => {
    const el = scroller.current!
    if (hold.current) {
      const target = document.getElementById(hold.current.id)
      if (target) el.scrollTop += target.getBoundingClientRect().top - hold.current.top
      hold.current = null
    } else if (stick.current) toBottom()
  }, [messages, thread?.pending])
  useEffect(() => {
    const watch = new ResizeObserver(() => stick.current && toBottom())
    watch.observe(content.current!)
    watch.observe(scroller.current!)
    return () => watch.disconnect()
  }, [toBottom])
  useEffect(() => {
    if (thread?.pending.length) stick.current = true
    if (thread?.pending.length) toBottom()
  }, [thread?.pending.length])
  useEffect(markSeen, [newest?.id, nearBottom, channel.id])

  const onScroll = () => {
    const el = scroller.current!
    const gap = el.scrollHeight - el.scrollTop - el.clientHeight
    stick.current = gap < 60 && !thread?.hasNewer
    if (stick.current !== nearBottom) useStore.setState({ nearBottom: stick.current })
    if (!thread || thread.loading) return
    const remember = (list: Element[]) => {
      const top = el.getBoundingClientRect().top
      const first = list.find((x) => x.id && x.getBoundingClientRect().bottom > top)
      if (first) hold.current = { id: first.id, top: first.getBoundingClientRect().top }
    }
    if (el.scrollTop < 300 && thread.hasOlder) {
      remember([...content.current!.querySelectorAll('[id^="m"]')])
      void loadOlder(channel.id)
    } else if (gap < 300 && thread.hasNewer) {
      remember([...content.current!.querySelectorAll('[id^="m"]')])
      void loadNewer(channel.id)
    }
  }

  const latest = async () => {
    if (thread?.hasNewer) await loadLatest(channel.id)
    stick.current = true
    useStore.setState({ nearBottom: true })
    requestAnimationFrame(toBottom)
  }

  // Who has read up to where, drawn under the last message they saw.
  const readers = new Map<number, number[]>()
  if (channel.spaceId === null && thread) {
    for (const [user, upTo] of Object.entries(thread.reads)) {
      if (Number(user) === me || !channel.memberIds.includes(Number(user))) continue
      let at: Message | undefined
      for (const m of messages) if (m.id <= upTo) at = m
      if (at) readers.set(at.id, [...(readers.get(at.id) ?? []), Number(user)])
    }
  }

  return (
    <div className="relative min-h-0 flex-1">
      <div ref={scroller} onScroll={onScroll} className="h-full overflow-y-auto overflow-x-hidden" style={{ overflowAnchor: 'none' }}>
        <div ref={content} role="log" aria-label="Messages" className="flex min-h-full flex-col justify-end pb-3 pt-6">
          {thread && !thread.hasOlder && !thread.loading && !thread.error && intro}
          {thread?.loading && <div className="grid place-items-center py-6 text-muted"><Spinner /></div>}
          {thread?.error && (
            <div className="flex flex-col items-center gap-3 py-8 text-center text-muted">
              <p>{thread.error}</p>
              <Button small onClick={() => loadLatest(channel.id)}>Try again</Button>
            </div>
          )}
          {messages.map((m, i) => {
            const prev = messages[i - 1]
            const newDay = !prev || !sameDay(prev.createdAt, m.createdAt)
            const isNew = thread!.newFrom === m.id
            return (
              <div key={m.id}>
                {newDay && (
                  <div className="mt-5 flex items-center gap-3 px-4 text-xs font-medium text-muted">
                    <span className="h-px flex-1 bg-line" />
                    {formatDay(m.createdAt)}
                    <span className="h-px flex-1 bg-line" />
                  </div>
                )}
                {isNew && (
                  <div className="mt-3 flex items-center gap-3 px-4 text-xs font-semibold text-pencil-ink">
                    <span className="h-px flex-1 bg-pencil/60" />
                    New
                  </div>
                )}
                <MessageItem message={m} grouped={!newDay && !isNew && !m.replyTo && continues(prev, m)} editing={editing === m.id} highlighted={glow === m.id} canModerate={canModerate} canReact={canReact} onReply={onReply} onEdit={onEdit} onJump={jump} />
                {readers.has(m.id) && <Seen ids={readers.get(m.id)!} oneToOne={channel.kind === 'dm'} mine={m.authorId === me} />}
              </div>
            )
          })}
          {thread?.pending.map((p, i) => (
            <PendingItem key={p.nonce} channelId={channel.id} p={p} grouped={i > 0 || continues(newest, { authorId: me, createdAt: p.createdAt })} />
          ))}
        </div>
      </div>
      {(!nearBottom || thread?.hasNewer) && messages.length > 0 && (
        <button onClick={latest} className="absolute bottom-3 left-1/2 flex -translate-x-1/2 animate-rise items-center gap-2 rounded-full bg-pencil px-4 py-1.5 text-sm font-semibold text-on-pencil shadow-lg">
          {channel.unread > 0 ? `${channel.unread} new` : 'Latest messages'}
          <ArrowDown size={15} />
        </button>
      )}
    </div>
  )
}

function Seen({ ids, oneToOne, mine }: { ids: number[]; oneToOne: boolean; mine: boolean }) {
  const users = useStore((s) => s.users)
  // In a one-to-one chat it only matters for your own last message.
  if (oneToOne) return mine ? <div className="px-4 pt-0.5 text-right text-xs text-faint">Seen</div> : null
  const names = ids.map((id) => users[id]?.displayName ?? 'Someone').join(', ')
  return (
    <div className="flex justify-end gap-1 px-4 pt-0.5" title={`Seen by ${names}`} aria-label={`Seen by ${names}`}>
      {ids.slice(0, 8).map((id) => <UserAvatar key={id} id={id} size={16} />)}
    </div>
  )
}
