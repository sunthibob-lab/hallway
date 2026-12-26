import { Copy, CornerUpLeft, Download, FileText, Flag, MoreHorizontal, Pencil, Phone, PhoneMissed, SmilePlus, Trash2 } from 'lucide-react'
import { memo, useEffect, useRef, useState } from 'react'
import type { Attachment, CallMeta, Message } from '../../../shared/types'
import { api, fileUrl } from '../lib/api'
import { isJustEmoji, QUICK } from '../lib/emoji'
import { duration, fileSize, formatFull, formatTime } from '../lib/format'
import { renderText } from '../lib/markdown'
import { attempt, dropPending, openModal, replaceMessage, sendMessage, toggleReaction, useStore, type Pending } from '../lib/store'
import { useFilter } from '../lib/safety'
import { EmojiPicker } from './EmojiPicker'
import { IconButton, Menu, useAnchor, UserAvatar } from './ui'

function Files({ files }: { files: Attachment[] }) {
  return (
    <div className="mt-1 flex flex-wrap gap-2">
      {files.map((f) => {
        const src = fileUrl(f.id)
        if (f.mime.startsWith('image/')) {
          // Reserve the space before the picture loads, so the list doesn't jump.
          const k = f.width && f.height ? Math.min(1, 380 / f.width, 300 / f.height) : 0
          return (
            <button key={f.id} onClick={() => openModal({ type: 'image', file: f })} className="max-w-full overflow-hidden rounded-xl bg-raised" aria-label={`Open picture ${f.name}`}>
              <img src={src} alt={f.name} loading="lazy" decoding="async" width={k ? Math.round(f.width! * k) : undefined} height={k ? Math.round(f.height! * k) : undefined} className="block h-auto max-h-[300px] max-w-full object-contain" />
            </button>
          )
        }
        if (f.mime.startsWith('audio/')) return <audio key={f.id} controls preload="none" src={src} className="max-w-full" />
        if (f.mime.startsWith('video/')) return <video key={f.id} controls preload="metadata" playsInline src={src} className="max-h-[300px] max-w-full rounded-xl bg-black" />
        return (
          <a key={f.id} href={`${src}?download`} download={f.name} className="flex max-w-full items-center gap-3 rounded-xl bg-raised px-3 py-2.5 hover:bg-hover">
            <FileText size={22} className="shrink-0 text-pencil-ink" />
            <span className="min-w-0">
              <span className="block truncate font-medium">{f.name}</span>
              <span className="text-sm text-muted">{fileSize(f.size)}</span>
            </span>
            <Download size={16} className="shrink-0 text-muted" />
          </a>
        )
      })}
    </div>
  )
}

function EditBox({ message, onDone }: { message: Message; onDone: () => void }) {
  const [text, setText] = useState(message.content)
  const box = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    const el = box.current!
    el.focus()
    el.setSelectionRange(text.length, text.length)
  }, [])
  const save = async () => {
    if (text.trim() === message.content) return onDone()
    const m = await attempt(() => api.patch<Message>(`/messages/${message.id}`, { content: text.trim() }))
    if (!m) return
    replaceMessage(m)
    onDone()
  }
  return (
    <div className="mt-1">
      <textarea
        ref={box}
        rows={Math.min(8, text.split('\n').length)}
        aria-label="Edit message"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') onDone()
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) (e.preventDefault(), void save())
        }}
        className="field resize-none"
      />
      <p className="mt-0.5 text-sm text-muted">
        <button className="text-pencil-ink hover:underline" onClick={save}>Save</button> (Return) or{' '}
        <button className="text-pencil-ink hover:underline" onClick={onDone}>cancel</button> (Esc)
      </p>
    </div>
  )
}

const systemText = (m: Message, name: string) => {
  if (m.type === 'call') {
    const { missed, seconds } = m.meta as CallMeta
    return missed ? `Missed call from ${name}` : `${name} started a call that lasted ${duration(seconds)}`
  }
  if (m.type === 'join') return `${name} joined the group`
  if (m.type === 'leave') return `${name} left the group`
  const to = (m.meta as { name?: string })?.name
  return to ? `${name} renamed the group to “${to}”` : `${name} removed the group’s name`
}

interface Props {
  message: Message
  grouped: boolean
  editing: boolean
  highlighted: boolean
  canModerate: boolean
  canReact: boolean
  onReply: (m: Message) => void
  onEdit: (id: number | null) => void
  onJump: (id: number) => void
}

export const MessageItem = memo(function MessageItem({ message: m, grouped, editing, highlighted, canModerate, canReact, onReply, onEdit, onJump }: Props) {
  const me = useStore((s) => s.me.id)
  const author = useStore((s) => s.users[m.authorId])
  const replyAuthor = useStore((s) => (m.replyTo ? s.users[m.replyTo.authorId] : undefined))
  const blocked = useStore((s) => s.friends.blocked.includes(m.authorId))
  const spaceId = useStore((s) => s.spaces.find((x) => x.channels.some((c) => c.id === m.channelId))?.id)
  const [shown, setShown] = useState(false)
  const [touched, setTouched] = useState(false)
  const picker = useAnchor()
  const menu = useAnchor()
  const filter = useFilter()
  const mine = m.authorId === me
  const name = author?.displayName ?? 'Someone'
  const profile = () => openModal({ type: 'profile', userId: m.authorId, spaceId })

  if (m.type !== 'text') {
    return (
      <div id={`m${m.id}`} className="flex items-center gap-2.5 px-4 py-1.5 text-sm text-muted">
        <span className="grid w-10 place-items-center">{m.type === 'call' ? (m.meta as CallMeta).missed ? <PhoneMissed size={16} className="text-eraser" /> : <Phone size={16} className="text-go" /> : <span className="h-px w-4 bg-line" />}</span>
        <span>{systemText(m, name)}</span>
        <time dateTime={m.createdAt} title={formatFull(m.createdAt)} className="text-xs text-faint">{formatTime(m.createdAt)}</time>
      </div>
    )
  }
  if (blocked && !shown) {
    return (
      <div className="px-4 py-1 pl-[68px] text-sm text-faint">
        Message from someone you blocked.{' '}
        <button onClick={() => setShown(true)} className="text-muted underline">Show</button>
      </div>
    )
  }

  const remove = () => openModal({ type: 'confirm', title: 'Delete this message?', body: 'It disappears for everyone. This can’t be undone.', action: 'Delete message', danger: true, run: () => api.del(`/messages/${m.id}`) })
  const active = picker.anchor || menu.anchor || touched
  const mentionsMe = m.mentions.includes(me) && !mine

  return (
    <div
      id={`m${m.id}`}
      data-active={active ? '' : undefined}
      onClick={(e) => window.matchMedia('(hover: none)').matches && !(e.target as HTMLElement).closest('button,a,textarea') && setTouched((t) => !t)}
      className={`msg-row group relative flex gap-3 px-4 py-0.5 transition-colors ${grouped ? '' : 'mt-3'} ${highlighted ? 'bg-pencil/20' : mentionsMe ? 'bg-pencil/10' : 'hover:bg-raised/45'}`}
    >
      <div className="w-10 shrink-0">
        {grouped ? (
          <time dateTime={m.createdAt} className="invisible block pt-1 text-right text-[11px] leading-none text-faint group-hover:visible">{formatTime(m.createdAt).replace(/\s?[AP]M/i, '')}</time>
        ) : (
          <button onClick={profile} aria-label={`${name}’s profile`} className="mt-0.5 rounded-[34%]">
            <UserAvatar id={m.authorId} size={40} />
          </button>
        )}
      </div>
      <div className="min-w-0 flex-1">
        {m.replyTo && (
          <button onClick={() => onJump(m.replyTo!.id)} className="mb-0.5 flex max-w-full items-center gap-1.5 text-sm text-muted hover:text-chalk">
            <CornerUpLeft size={13} className="shrink-0 -scale-y-100" />
            <b className="shrink-0 font-medium">{replyAuthor?.displayName ?? 'Someone'}</b>
            <span className="truncate">{filter(m.replyTo.content)}</span>
          </button>
        )}
        {!grouped && (
          <div className="flex items-baseline gap-2">
            <button onClick={profile} className="truncate font-semibold hover:underline">{name}</button>
            <time dateTime={m.createdAt} title={formatFull(m.createdAt)} className="shrink-0 text-xs text-faint">{formatTime(m.createdAt)}</time>
          </div>
        )}
        {editing ? (
          <EditBox message={m} onDone={() => onEdit(null)} />
        ) : (
          m.content && (
            <div className={`msg-body ${isJustEmoji(m.content) ? 'py-1 text-4xl leading-tight' : ''}`}>
              {renderText(m.content, m.mentions, mine ? (s) => s : filter)}
              {m.editedAt && <span title={formatFull(m.editedAt)} className="ml-1 text-xs text-faint">(edited)</span>}
            </div>
          )
        )}
        {m.attachments.length > 0 && <Files files={m.attachments} />}
        {m.reactions.length > 0 && (
          <div className="mb-1 mt-1 flex flex-wrap gap-1">
            {m.reactions.map((r) => (
              <Reaction key={r.emoji} message={m} emoji={r.emoji} ids={r.userIds} mine={r.userIds.includes(me)} />
            ))}
          </div>
        )}
      </div>

      {!editing && (
        <div className={`absolute -top-4 right-4 z-10 rounded-xl border border-line bg-side shadow-lg ${active ? 'flex' : 'hidden group-focus-within:flex group-hover:flex'}`}>
          {canReact && (
            <>
              {QUICK.slice(0, 3).map((e) => (
                <button key={e} aria-label={`React with ${e}`} onClick={() => toggleReaction(m, e)} className="hidden h-8 w-8 place-items-center rounded-lg text-lg hover:bg-raised sm:grid">{e}</button>
              ))}
              <IconButton label="Add reaction" className="h-8 w-8" onClick={picker.open}><SmilePlus size={17} /></IconButton>
              <IconButton label="Reply" className="h-8 w-8" onClick={() => onReply(m)}><CornerUpLeft size={17} /></IconButton>
            </>
          )}
          {mine && <IconButton label="Edit" className="h-8 w-8" onClick={() => onEdit(m.id)}><Pencil size={16} /></IconButton>}
          <IconButton label="More" className="h-8 w-8" onClick={menu.open}><MoreHorizontal size={17} /></IconButton>
        </div>
      )}
      {picker.anchor && <EmojiPicker anchor={picker.anchor} onClose={picker.close} onPick={(e) => toggleReaction(m, e)} />}
      {menu.anchor && (
        <Menu
          anchor={menu.anchor}
          onClose={menu.close}
          items={[
            !!m.content && { label: 'Copy text', icon: <Copy size={16} />, run: () => void navigator.clipboard?.writeText(m.content) },
            !mine && { label: 'Report', icon: <Flag size={16} />, run: () => openModal({ type: 'report', userId: m.authorId, message: m, spaceId }) },
            (mine || canModerate) && { label: 'Delete', icon: <Trash2 size={16} />, danger: true, run: remove },
          ]}
        />
      )}
    </div>
  )
})

function Reaction({ message, emoji, ids, mine }: { message: Message; emoji: string; ids: number[]; mine: boolean }) {
  const users = useStore((s) => s.users)
  const names = ids.slice(0, 12).map((id) => users[id]?.displayName ?? 'Someone').join(', ')
  return (
    <button title={`${names}${ids.length > 12 ? ` and ${ids.length - 12} more` : ''}`} aria-pressed={mine} aria-label={`${emoji}, ${ids.length}`} onClick={() => toggleReaction(message, emoji)} className={`flex h-7 items-center gap-1.5 rounded-full border px-2 text-sm tabular-nums ${mine ? 'border-pencil/70 bg-pencil/15 text-pencil-ink' : 'border-transparent bg-raised hover:border-line'}`}>
      <span className="text-base leading-none">{emoji}</span>
      {ids.length}
    </button>
  )
}

export function PendingItem({ channelId, p, grouped }: { channelId: number; p: Pending; grouped: boolean }) {
  const me = useStore((s) => s.me)
  return (
    <div className={`flex gap-3 px-4 py-0.5 ${grouped ? '' : 'mt-3'}`}>
      <div className="w-10 shrink-0">{!grouped && <UserAvatar id={me.id} size={40} />}</div>
      <div className="min-w-0 flex-1">
        {!grouped && <div className="font-semibold">{me.displayName}</div>}
        <div className={`msg-body ${p.failed ? '' : 'opacity-60'}`}>{renderText(p.content, [], (s) => s)}</div>
        {p.files.length > 0 && <div className="text-sm text-muted">{p.files.map((f) => f.name).join(', ')}</div>}
        {p.failed && (
          <p role="alert" className="text-sm text-eraser">
            Not sent. {p.failed}{' '}
            <button className="font-medium underline" onClick={() => sendMessage(channelId, p.content, p.files, p.replyTo, p)}>Try again</button>{' · '}
            <button className="underline" onClick={() => dropPending(channelId, p.nonce)}>Discard</button>
          </p>
        )}
      </div>
    </div>
  )
}
