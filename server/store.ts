// Turns database rows into the shapes the browser uses.
import {
  DEFAULT_PERMS,
  DEFAULT_SETTINGS,
  type Attachment,
  type Channel,
  type FriendState,
  type Me,
  type Message,
  type PublicUser,
  type Reaction,
  type Space,
} from '../shared/types.ts'
import { one, pool, rows, run, type Db } from './db.ts'

type Row = Record<string, any>

export const USER_COLS = 'u.id, u.username, u.display_name, u.avatar_id, u.hue'

export const toUser = (r: Row): PublicUser => ({ id: r.id, username: r.username, displayName: r.display_name, avatar: r.avatar_id, hue: r.hue })

export async function usersById(ids: Iterable<number>): Promise<PublicUser[]> {
  const list = [...new Set(ids)]
  if (!list.length) return []
  return (await rows(`select ${USER_COLS} from users u where u.id = any($1)`, [list])).map(toUser)
}

export async function getMe(userId: number): Promise<Me> {
  const r = (await one('select * from users where id = $1', [userId]))!
  return {
    ...toUser(r),
    bio: r.bio,
    statusPref: r.status_pref,
    settings: { ...DEFAULT_SETTINGS, ...r.settings },
    isAdmin: r.is_admin,
    createdAt: r.created_at,
  }
}

export async function friendState(userId: number): Promise<FriendState> {
  const r = await rows<{ kind: keyof FriendState; id: number }>(
    `select 'friends' as kind, case when a_id = $1 then b_id else a_id end as id from friendships where a_id = $1 or b_id = $1
     union all select 'incoming', from_id from friend_requests where to_id = $1
     union all select 'outgoing', to_id from friend_requests where from_id = $1
     union all select 'blocked', blocked_id from blocks where blocker_id = $1`,
    [userId],
  )
  const out: FriendState = { friends: [], incoming: [], outgoing: [], blocked: [] }
  for (const x of r) out[x.kind].push(x.id)
  return out
}

export async function friendIds(userId: number): Promise<number[]> {
  return (await rows<{ id: number }>('select case when a_id = $1 then b_id else a_id end as id from friendships where a_id = $1 or b_id = $1', [userId])).map((r) => r.id)
}

const CHANNEL_SQL = `
  select c.*, coalesce(st.muted, false) as muted, un.unread, un.mentions as mention_count,
    case when c.space_id is null then (select array_agg(user_id order by joined_at, user_id) from channel_members where channel_id = c.id) end as member_ids
  from channels c
  left join channel_state st on st.channel_id = c.id and st.user_id = $1
  cross join lateral (
    select count(*)::int as unread, (count(*) filter (where $1 = any(x.mentions)))::int as mentions
    from (select m.mentions from messages m
          where m.channel_id = c.id and m.id > coalesce(st.last_read_id, 0) and m.author_id <> $1
          order by m.id desc limit 100) x
  ) un`

const toChannel = (r: Row): Channel => ({
  id: r.id,
  kind: r.kind,
  spaceId: r.space_id,
  name: r.name,
  topic: r.topic,
  readOnly: r.read_only,
  staffOnly: r.staff_only,
  ownerId: r.owner_id,
  position: r.position,
  memberIds: r.member_ids ?? [],
  lastMessageAt: r.last_message_at,
  unread: r.unread,
  mentions: r.mention_count,
  muted: r.muted,
})

export async function listDms(userId: number, only?: number): Promise<Channel[]> {
  const r = await rows(
    `${CHANNEL_SQL} join channel_members me on me.channel_id = c.id and me.user_id = $1
     where ($2::bigint is null or c.id = $2) order by coalesce(c.last_message_at, c.created_at) desc`,
    [userId, only ?? null],
  )
  return r.map(toChannel)
}

export async function listSpaces(userId: number, only?: number): Promise<Space[]> {
  const params = [userId, only ?? null]
  const [spaces, channels] = await Promise.all([
    rows(
      `select s.*, sm.role, sm.timeout_until, (select count(*)::int from space_members x where x.space_id = s.id) as member_count
       from spaces s join space_members sm on sm.space_id = s.id and sm.user_id = $1
       where ($2::bigint is null or s.id = $2) order by sm.joined_at, s.id`,
      params,
    ),
    rows(
      `${CHANNEL_SQL} join space_members sm on sm.space_id = c.space_id and sm.user_id = $1
       where (not c.staff_only or sm.role <> 'member') and ($2::bigint is null or c.space_id = $2)
       order by c.position, c.id`,
      params,
    ),
  ])
  return spaces.map((s) => ({
    id: s.id,
    name: s.name,
    description: s.description,
    icon: s.icon_id,
    hue: s.hue,
    isPublic: s.is_public,
    ownerId: s.owner_id,
    perms: { ...DEFAULT_PERMS, ...s.perms },
    myRole: s.role,
    timeoutUntil: s.timeout_until,
    memberCount: s.member_count,
    channels: channels.filter((c) => c.space_id === s.id).map(toChannel),
  }))
}

const groupBy = <T extends Row>(list: T[], key: string) => {
  const m = new Map<number, T[]>()
  for (const x of list) m.set(x[key], [...(m.get(x[key]) ?? []), x])
  return m
}

/** Adds attachments, reactions and reply previews to raw message rows. */
export async function toMessages(list: Row[], db: Db = pool): Promise<Message[]> {
  if (!list.length) return []
  const ids = list.map((m) => m.id)
  const replyIds = list.map((m) => m.reply_to).filter((x) => x !== null)
  // One at a time: inside a transaction these share a single connection.
  const files = await rows('select id, message_id, name, mime, size, width, height from files where message_id = any($1) order by created_at', [ids], db)
  const reacts = await rows('select message_id, emoji, array_agg(user_id order by created_at) as user_ids from reactions where message_id = any($1) group by 1, 2 order by min(created_at)', [ids], db)
  const replies = replyIds.length
    ? await rows(
        `select m.id, m.author_id, case when m.content = '' then 'Attachment' else left(m.content, 160) end as content from messages m where m.id = any($1)`,
        [replyIds],
        db,
      )
    : []
  const filesOf = groupBy(files, 'message_id')
  const reactsOf = groupBy(reacts, 'message_id')
  return list.map((m) => {
    const reply = m.reply_to === null ? undefined : replies.find((r) => r.id === m.reply_to)
    return {
      id: m.id,
      channelId: m.channel_id,
      authorId: m.author_id,
      type: m.type,
      content: m.content,
      meta: m.meta,
      replyTo: reply ? { id: reply.id, authorId: reply.author_id, content: reply.content } : null,
      attachments: (filesOf.get(m.id) ?? []).map((f): Attachment => ({ id: f.id, name: f.name, mime: f.mime, size: f.size, width: f.width, height: f.height })),
      reactions: (reactsOf.get(m.id) ?? []).map((r): Reaction => ({ emoji: r.emoji, userIds: r.user_ids })),
      mentions: m.mentions,
      createdAt: m.created_at,
      editedAt: m.edited_at,
    }
  })
}

export async function getMessage(id: number): Promise<Message | undefined> {
  return (await toMessages(await rows('select * from messages where id = $1', [id])))[0]
}

export async function audit(spaceId: number | null, actorId: number, action: string, target = '') {
  await run('insert into audit_log (space_id, actor_id, action, target) values ($1, $2, $3, $4)', [spaceId, actorId, action, target.slice(0, 200)])
}
