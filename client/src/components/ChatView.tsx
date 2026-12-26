import { ArrowLeft, Bell, BellOff, Hash, LogOut, Megaphone, MoreHorizontal, Pencil, Phone, Search, Shield, UserPlus, Users, Video, Volume2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { Channel, Message, Space } from '../../../shared/types'
import { api } from '../lib/api'
import { join, useCall } from '../lib/call'
import { channelTitle, presenceText, until } from '../lib/format'
import { attempt, openModal, useStore } from '../lib/store'
import { CallStage, VoiceLobby } from './Call'
import { Composer } from './Composer'
import { MessageList } from './MessageList'
import { MembersPanel, SearchPanel } from './Panels'
import { Avatar, Button, IconButton, Menu, useAnchor, UserAvatar } from './ui'

export function BackButton() {
  return (
    <IconButton label="Back to conversations" className="md:hidden" onClick={() => useStore.setState({ navOpen: true })}>
      <ArrowLeft size={20} />
    </IconButton>
  )
}

export function ChatView({ channel, space, jumpTo }: { channel: Channel; space?: Space; jumpTo: { id: number; key: number } | null }) {
  const me = useStore((s) => s.me.id)
  const users = useStore((s) => s.users)
  const presence = useStore((s) => s.presence)
  const panel = useStore((s) => s.panel)
  const friends = useStore((s) => s.friends)
  const uploads = useStore((s) => s.config.uploads)
  const call = useStore((s) => s.calls[channel.id])
  const inThisCall = useCall((s) => s.channelId === channel.id && s.status !== 'idle')
  const [replyTo, setReplyTo] = useState<Message | null>(null)
  const [editing, setEditing] = useState<number | null>(null)
  const [dropped, setDropped] = useState<File[]>([])
  const [dragging, setDragging] = useState(false)
  const [chatOpen, setChatOpen] = useState(true)
  const menu = useAnchor()

  useEffect(() => {
    setReplyTo(null)
    setEditing(null)
    setChatOpen(true)
  }, [channel.id])

  const title = channelTitle(channel, users, me)
  const other = channel.kind === 'dm' ? channel.memberIds.find((id) => id !== me) : undefined
  const isStaff = !!space && space.myRole !== 'member'
  const timeout = space?.timeoutUntil && Date.parse(space.timeoutUntil) > Date.now() ? space.timeoutUntil : null
  const canVideo = !space || space.perms.video || isStaff
  const voice = channel.kind === 'voice'

  const disabled =
    channel.kind === 'dm' && !other ? 'This account was deleted.'
    : other && friends.blocked.includes(other) ? 'You blocked this person. Unblock them to talk again.'
    : timeout ? `A moderator paused your messages. You can write again in ${until(timeout)}.`
    : channel.readOnly && !isStaff ? 'Only moderators can post here.'
    : null

  const drop = (e: React.DragEvent) => {
    e.preventDefault()
    setDragging(false)
    const list = [...e.dataTransfer.files]
    if (list.length && !disabled) setDropped(list)
  }
  const togglePanel = (p: 'members' | 'search') => useStore.setState({ panel: panel === p ? null : p })
  const leaveGroup = () => openModal({ type: 'confirm', title: 'Leave this group?', body: 'You won’t see its messages anymore. A friend in the group can add you back.', action: 'Leave group', danger: true, run: () => api.del(`/group-chats/${channel.id}/members/${me}`) })

  return (
    <div className="flex h-full min-w-0">
      <section className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 shrink-0 items-center gap-1 border-b border-line/70 px-2 sm:px-3">
          <BackButton />
          <div className="flex min-w-0 flex-1 items-center gap-2.5 px-1">
            {other ? (
              <button className="flex min-w-0 items-center gap-2.5 rounded-lg" onClick={() => openModal({ type: 'profile', userId: other })}>
                <UserAvatar id={other} size={32} withStatus />
                <span className="min-w-0 text-left leading-tight">
                  <h1 className="truncate text-base">{title}</h1>
                  <span className="block truncate text-xs text-muted">{presenceText(presence[other])}</span>
                </span>
              </button>
            ) : (
              <>
                {voice ? <Volume2 size={19} className="shrink-0 text-muted" /> : channel.readOnly ? <Megaphone size={18} className="shrink-0 text-muted" /> : space ? <Hash size={19} className="shrink-0 text-muted" /> : <Users size={19} className="shrink-0 text-muted" />}
                <h1 className="truncate text-base">{title}</h1>
                {channel.staffOnly && <span title="Only moderators see this"><Shield size={14} className="text-muted" /></span>}
                {channel.topic && <p className="hidden min-w-0 truncate border-l border-line pl-2.5 text-sm text-muted lg:block">{channel.topic}</p>}
              </>
            )}
          </div>
          {!space && !inThisCall && !disabled && channel.memberIds.length > 1 && (
            <>
              <IconButton label="Start a voice call" onClick={() => join(channel.id)}><Phone size={19} /></IconButton>
              <IconButton label="Start a video call" onClick={() => join(channel.id, { camera: true })}><Video size={20} /></IconButton>
            </>
          )}
          {!voice && <IconButton label="Search messages" active={panel === 'search'} onClick={() => togglePanel('search')}><Search size={18} /></IconButton>}
          {channel.kind !== 'dm' && <IconButton label="Members" active={panel === 'members'} onClick={() => togglePanel('members')}><Users size={18} /></IconButton>}
          {!voice && <IconButton label="More" onClick={menu.open}><MoreHorizontal size={19} /></IconButton>}
          {menu.anchor && (
            <Menu
              anchor={menu.anchor}
              onClose={menu.close}
              items={[
                { label: channel.muted ? 'Unmute notifications' : 'Mute notifications', icon: channel.muted ? <Bell size={16} /> : <BellOff size={16} />, run: () => void attempt(() => api.put(`/channels/${channel.id}/mute`, { muted: !channel.muted })) },
                channel.kind === 'group_dm' && { label: 'Add people', icon: <UserPlus size={16} />, run: () => openModal({ type: 'new-chat', addTo: channel.id }) },
                channel.kind === 'group_dm' && { label: 'Rename group', icon: <Pencil size={16} />, run: () => openModal({ type: 'rename-group', channel }) },
                channel.kind === 'group_dm' && { label: 'Leave group', icon: <LogOut size={16} />, danger: true, run: leaveGroup },
              ]}
            />
          )}
        </header>

        {inThisCall && (
          <div className={voice || !chatOpen ? 'min-h-0 flex-1' : 'h-[56%] min-h-[260px] shrink-0 border-b border-line/70'}>
            <CallStage channel={channel} chatOpen={chatOpen} onToggleChat={voice ? undefined : () => setChatOpen((o) => !o)} isStaff={isStaff} canVideo={canVideo} />
          </div>
        )}
        {voice && !inThisCall && (
          <VoiceLobby channel={channel} canVideo={canVideo} blockedReason={timeout ? `A moderator gave you a timeout. You can join again in ${until(timeout)}.` : !space!.perms.voice && !isStaff ? 'Only moderators can use voice rooms in this space.' : null} />
        )}
        {!voice && call && !inThisCall && (
          <div className="flex items-center gap-3 border-b border-line/70 bg-go/15 px-4 py-2">
            <Phone size={17} className="shrink-0 text-go" />
            <span className="min-w-0 flex-1 truncate text-sm">{call.participants.map((p) => users[p.userId]?.displayName).join(', ')} {call.participants.length === 1 ? 'is' : 'are'} in a call</span>
            <Button small tone="go" onClick={() => join(channel.id)}>Join</Button>
            <Button small onClick={() => join(channel.id, { camera: true })}>With video</Button>
          </div>
        )}

        {!voice && !(inThisCall && !chatOpen) && (
          <div className="relative flex min-h-0 flex-1 flex-col" onDragOver={(e) => (e.preventDefault(), setDragging(true))} onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setDragging(false)} onDrop={drop}>
            <MessageList
              key={channel.id}
              channel={channel}
              jumpTo={jumpTo}
              canModerate={isStaff}
              canReact={!disabled || (!!space && !timeout)}
              editing={editing}
              onEdit={setEditing}
              onReply={setReplyTo}
              intro={<Intro channel={channel} title={title} other={other} />}
            />
            <Typing channelId={channel.id} />
            <Composer
              key={`c${channel.id}`}
              channel={channel}
              title={space ? `#${channel.name}` : title}
              disabled={disabled}
              canUpload={uploads && (!space || space.perms.upload || isStaff)}
              replyTo={replyTo}
              onClearReply={() => setReplyTo(null)}
              dropped={dropped}
              onDropped={() => setDropped([])}
              onEditLast={() => {
                const mine = useStore.getState().threads[channel.id]?.messages.filter((m) => m.authorId === me && m.type === 'text').at(-1)
                if (mine) setEditing(mine.id)
              }}
            />
            {dragging && !disabled && <div className="pointer-events-none absolute inset-2 z-20 grid place-items-center rounded-2xl border-2 border-dashed border-pencil bg-board/90 font-display text-xl font-semibold">Drop to share in {title}</div>}
          </div>
        )}
      </section>
      {panel === 'search' && !voice && <SearchPanel channel={channel} space={space} />}
      {panel === 'members' && channel.kind !== 'dm' && <MembersPanel channel={channel} space={space} />}
    </div>
  )
}

function Intro({ channel, title, other }: { channel: Channel; title: string; other?: number }) {
  const user = useStore((s) => (other ? s.users[other] : undefined))
  return (
    <div className="px-4 pb-2">
      {user ? <Avatar user={user} size={72} /> : null}
      <h2 className="mt-3 text-2xl">{channel.spaceId ? `#${channel.name}` : title}</h2>
      <p className="text-muted">
        {user ? `This is the start of your chat with ${user.displayName} (@${user.username}).` : channel.topic || (channel.spaceId ? 'This is the start of the channel.' : 'This is the start of the group.')}
      </p>
    </div>
  )
}

function Typing({ channelId }: { channelId: number }) {
  const who = useStore((s) => s.typing[channelId])
  const users = useStore((s) => s.users)
  const blocked = useStore((s) => s.friends.blocked)
  const names = Object.keys(who ?? {}).map(Number).filter((id) => !blocked.includes(id)).map((id) => users[id]?.displayName ?? 'Someone')
  return (
    <div aria-live="polite" className="h-5 shrink-0 truncate px-5 text-xs text-muted">
      {names.length > 0 && (names.length === 1 ? `${names[0]} is typing…` : names.length === 2 ? `${names[0]} and ${names[1]} are typing…` : 'Several people are typing…')}
    </div>
  )
}
