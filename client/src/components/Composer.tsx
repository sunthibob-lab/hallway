import { FileText, Paperclip, SendHorizontal, Smile, X } from 'lucide-react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { Attachment, Channel, Message } from '../../../shared/types'
import { errorText, fileUrl } from '../lib/api'
import { fileSize } from '../lib/format'
import { personalDetail } from '../lib/safety'
import { socket } from '../lib/socket'
import { sendMessage, toast, useStore } from '../lib/store'
import { uploadFile } from '../lib/upload'
import { EmojiPicker } from './EmojiPicker'
import { Avatar, Button, IconButton, Spinner, useAnchor } from './ui'

interface Draft {
  text: string
  files: Attachment[]
}
/** Unsent text survives switching between conversations. */
const drafts = new Map<number, Draft>()

const ACCEPT = 'image/*,.pdf,.txt,.md,.csv,.doc,.docx,.ppt,.pptx,.xls,.xlsx,.pages,.key,.numbers,.mp3,.m4a,.mp4,.mov'

export function Composer({ channel, title, disabled, canUpload, replyTo, onClearReply, dropped, onDropped, onEditLast }: {
  channel: Channel
  title: string
  disabled: string | null
  canUpload: boolean
  replyTo: Message | null
  onClearReply: () => void
  dropped: File[]
  onDropped: () => void
  onEditLast: () => void
}) {
  const [text, setText] = useState(() => drafts.get(channel.id)?.text ?? '')
  const [files, setFiles] = useState<Attachment[]>(() => drafts.get(channel.id)?.files ?? [])
  const [uploading, setUploading] = useState(0)
  const [warn, setWarn] = useState<string | null>(null)
  const [cursor, setCursor] = useState(0)
  const [pick, setPick] = useState(0)
  const box = useRef<HTMLTextAreaElement>(null)
  const chooser = useRef<HTMLInputElement>(null)
  const lastTyping = useRef(0)
  const emoji = useAnchor()
  const users = useStore((s) => s.users)
  const members = useStore((s) => (channel.spaceId ? s.members[channel.spaceId] : undefined))
  const replyUser = useStore((s) => (replyTo ? s.users[replyTo.authorId] : undefined))
  const { maxUploadMb } = useStore((s) => s.config)

  useEffect(() => void drafts.set(channel.id, { text, files }), [text, files, channel.id])
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`
  }, [text])
  // Don't pop up a phone keyboard just because a chat was opened.
  useEffect(() => {
    if (window.matchMedia('(hover: hover)').matches || replyTo) box.current?.focus()
  }, [channel.id, replyTo])

  const addFiles = async (list: File[]) => {
    if (!canUpload) return toast('File sharing is turned off here.', 'error')
    const room = 6 - files.length - uploading
    if (list.length > room) toast('You can attach up to 6 files to one message.')
    for (const f of list.slice(0, Math.max(0, room))) {
      setUploading((n) => n + 1)
      try {
        const done = await uploadFile(channel.id, f, maxUploadMb)
        setFiles((x) => [...x, done])
      } catch (e) {
        toast(errorText(e), 'error')
      } finally {
        setUploading((n) => n - 1)
      }
    }
  }
  useEffect(() => {
    if (!dropped.length) return
    void addFiles(dropped)
    onDropped()
  }, [dropped])

  // ---- @mentions ----
  const typed = /(?:^|\s)@([a-z0-9_.]{0,20})$/i.exec(text.slice(0, cursor))?.[1]?.toLowerCase()
  const options = useMemo(() => {
    if (typed === undefined) return []
    const ids = channel.spaceId ? (members ?? []).map((m) => m.userId) : channel.memberIds
    return ids
      .map((id) => users[id])
      .filter((u) => u && (u.username.startsWith(typed) || u.displayName.toLowerCase().startsWith(typed)))
      .slice(0, 6)
  }, [typed, members, users, channel])
  useEffect(() => setPick(0), [typed])
  const insertMention = (username: string) => {
    const start = cursor - (typed?.length ?? 0)
    const next = `${text.slice(0, start)}${username} ${text.slice(cursor)}`
    setText(next)
    placeCursor(start + username.length + 1)
  }
  const placeCursor = (at: number) =>
    requestAnimationFrame(() => {
      box.current?.focus()
      box.current?.setSelectionRange(at, at)
      setCursor(at)
    })

  const send = (sure = false) => {
    const content = text.trim()
    if ((!content && !files.length) || uploading) return
    if (content.length > 4000) return toast('Messages can be up to 4,000 characters.', 'error')
    const detail = channel.kind === 'dm' || sure ? null : personalDetail(content)
    if (detail) return setWarn(detail)
    void sendMessage(channel.id, content, files, replyTo)
    setText('')
    setFiles([])
    setWarn(null)
    onClearReply()
    lastTyping.current = 0
    box.current?.focus()
  }

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return
    if (options.length) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        return setPick((p) => (p + (e.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length)
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault()
        return insertMention(options[pick].username)
      }
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      send()
    } else if (e.key === 'Escape' && replyTo) onClearReply()
    else if (e.key === 'ArrowUp' && !text) {
      e.preventDefault()
      onEditLast()
    }
  }

  if (disabled) return <div className="mx-4 mb-4 rounded-2xl bg-raised px-4 py-3 text-center text-sm text-muted">{disabled}</div>

  return (
    <div className="relative px-3 pb-3 sm:px-4 sm:pb-4">
      {options.length > 0 && (
        <ul role="listbox" aria-label="People" className="absolute bottom-full left-4 z-20 mb-1 w-64 rounded-2xl border border-line bg-side p-1.5 shadow-xl">
          {options.map((u, i) => (
            <li key={u.id} role="option" aria-selected={i === pick} onPointerDown={(e) => (e.preventDefault(), insertMention(u.username))} onPointerEnter={() => setPick(i)} className={`flex cursor-pointer items-center gap-2 rounded-xl px-2 py-1.5 ${i === pick ? 'bg-raised' : ''}`}>
              <Avatar user={u} size={24} />
              <span className="truncate text-sm font-medium">{u.displayName}</span>
              <span className="truncate text-sm text-muted">@{u.username}</span>
            </li>
          ))}
        </ul>
      )}
      {warn && (
        <div role="alert" className="mb-2 flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-pencil/15 px-4 py-2.5 text-sm">
          <span>That looks like {warn}. Everyone in {title} will see it.</span>
          <span className="flex gap-2">
            <Button small tone="primary" onClick={() => (setWarn(null), box.current?.focus())}>Edit message</Button>
            <Button small onClick={() => send(true)}>Send anyway</Button>
          </span>
        </div>
      )}
      <div className="rounded-2xl bg-raised focus-within:ring-1 focus-within:ring-pencil/60">
        {replyTo && (
          <div className="flex items-center gap-2 border-b border-line/70 py-1 pl-4 pr-1.5 text-sm text-muted">
            <span className="min-w-0 flex-1 truncate">
              Replying to <b className="font-medium text-chalk">{replyUser?.displayName}</b>: {replyTo.content || 'Attachment'}
            </span>
            <IconButton label="Cancel reply" className="h-7 w-7" onClick={onClearReply}>
              <X size={15} />
            </IconButton>
          </div>
        )}
        {(files.length > 0 || uploading > 0) && (
          <div className="flex flex-wrap gap-2 px-3 pt-3">
            {files.map((f) => (
              <div key={f.id} className="relative flex h-16 items-center gap-2 overflow-hidden rounded-xl bg-board">
                {f.mime.startsWith('image/') ? (
                  <img src={fileUrl(f.id)} alt={f.name} className="h-16 w-16 object-cover" />
                ) : (
                  <span className="flex items-center gap-2 pl-3 pr-9 text-sm">
                    <FileText size={18} className="text-muted" />
                    <span>
                      <span className="block max-w-40 truncate">{f.name}</span>
                      <span className="text-xs text-muted">{fileSize(f.size)}</span>
                    </span>
                  </span>
                )}
                <button aria-label={`Remove ${f.name}`} onClick={() => setFiles((x) => x.filter((y) => y.id !== f.id))} className="absolute right-1 top-1 grid h-6 w-6 place-items-center rounded-full bg-black/70 text-white">
                  <X size={13} />
                </button>
              </div>
            ))}
            {uploading > 0 && (
              <div className="grid h-16 w-16 place-items-center rounded-xl bg-board">
                <Spinner size={18} />
              </div>
            )}
          </div>
        )}
        <div className="flex items-end gap-0.5 p-1.5">
          {canUpload && (
            <>
              <input ref={chooser} type="file" multiple accept={ACCEPT} className="hidden" onChange={(e) => (void addFiles([...(e.target.files ?? [])]), (e.target.value = ''))} />
              <IconButton label="Attach a file" onClick={() => chooser.current?.click()}>
                <Paperclip size={19} />
              </IconButton>
            </>
          )}
          <textarea
            ref={box}
            rows={1}
            value={text}
            aria-label={`Message ${title}`}
            placeholder={`Message ${title}`}
            onChange={(e) => {
              setText(e.target.value)
              setCursor(e.target.selectionStart)
              setWarn(null)
              if (e.target.value && Date.now() - lastTyping.current > 3000) {
                lastTyping.current = Date.now()
                socket?.volatile.emit('typing', { channelId: channel.id })
              }
            }}
            onSelect={(e) => setCursor(e.currentTarget.selectionStart)}
            onKeyDown={onKeyDown}
            onPaste={(e) => {
              const list = [...e.clipboardData.files]
              if (!list.length) return
              e.preventDefault()
              void addFiles(list)
            }}
            className="max-h-[200px] min-w-0 flex-1 resize-none bg-transparent px-2 py-[7px] leading-[22px] outline-none placeholder:text-faint"
            style={{ outline: 'none' }}
          />
          <IconButton label="Add emoji" onClick={emoji.open}>
            <Smile size={19} />
          </IconButton>
          <IconButton label="Send" disabled={(!text.trim() && !files.length) || uploading > 0} onClick={() => send()} className={text.trim() || files.length ? '!bg-pencil !text-on-pencil' : ''}>
            <SendHorizontal size={18} />
          </IconButton>
        </div>
      </div>
      {emoji.anchor && (
        <EmojiPicker
          anchor={emoji.anchor}
          side="above"
          onClose={emoji.close}
          onPick={(e) => {
            setText(text.slice(0, cursor) + e + text.slice(cursor))
            placeCursor(cursor + e.length)
          }}
        />
      )}
    </div>
  )
}
