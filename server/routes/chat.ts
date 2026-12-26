import { Router } from 'express'
import { z } from 'zod'
import type { MessagePage } from '../../shared/types.ts'
import { areFriends, assertCanDm, assertCanPost, channelAccess, isStaff, settingsOf, spaceRole, timedOut, visibleChannelIds, type Access } from '../access.ts'
import { cancelRing, removeFromCall } from '../calls.ts'
import { one, rows, run, tx } from '../db.ts'
import { bad, cleanText, forbidden, id, limit, notFound, param, parse, text } from '../http.ts'
import { broadcastMessage, insertMessage, markRead, postSystemMessage } from '../messages.ts'
import { presenceOf, syncRooms, toChannel, toUser } from '../realtime.ts'
import { audit, getMessage, listDms, toMessages, usersById } from '../store.ts'
import { ROLE_RANK } from '../../shared/types.ts'
import { dmKey } from './friends.ts'

export const chat = Router()

const PAGE = 50
const MAX_GROUP = 12

// ---- Direct messages and group chats ----

chat.post('/dms', async (req, res) => {
  const other = parse(z.object({ userId: id }), req.body).userId
  const me = req.userId
  if (other === me) throw bad('You can’t message yourself.')
  const key = dmKey(me, other)
  let dm = await one<{ id: number }>('select id from channels where dm_key = $1', [key])
  if (!dm) {
    await assertCanDm(me, other)
    limit('new-dm', me, 30, 3600)
    dm = await tx(async (db) => {
      const c = await one<{ id: number }>(`insert into channels (kind, dm_key) values ('dm', $1) on conflict (dm_key) do update set dm_key = excluded.dm_key returning id`, [key], db)
      await run('insert into channel_members (channel_id, user_id) values ($1, $2), ($1, $3) on conflict do nothing', [c!.id, me, other], db)
      return c!
    })
    await Promise.all([syncRooms(me), syncRooms(other)])
  }
  res.json(await dmPayload(me, dm.id))
})

async function dmPayload(me: number, channelId: number) {
  const [channel] = await listDms(me, channelId)
  if (!channel) throw notFound('That conversation isn’t available.')
  return { channel, users: await usersById(channel.memberIds), presence: await presenceOf(channel.memberIds, me) }
}

chat.get('/dms/:id', async (req, res) => {
  res.json(await dmPayload(req.userId, param(req, 'id')))
})

async function assertAllFriends(me: number, ids: number[]) {
  for (const other of ids) if (!(await areFriends(me, other))) throw forbidden('You can only add your friends to a group chat.')
}

chat.post('/group-chats', async (req, res) => {
  const input = parse(z.object({ name: text(0, 60, 'Name').default(''), userIds: z.array(id).min(1, 'Pick at least one friend.').max(MAX_GROUP - 1, `Group chats hold up to ${MAX_GROUP} people.`) }), req.body)
  const me = req.userId
  limit('new-group', me, 10, 3600)
  const others = [...new Set(input.userIds)].filter((u) => u !== me)
  await assertAllFriends(me, others)
  const c = await tx(async (db) => {
    const ch = await one<{ id: number }>(`insert into channels (kind, name, owner_id) values ('group_dm', $1, $2) returning id`, [input.name, me], db)
    await run('insert into channel_members (channel_id, user_id) select $1, unnest($2::bigint[])', [ch!.id, [me, ...others]], db)
    return ch!
  })
  await Promise.all([me, ...others].map(syncRooms))
  toChannel(c.id).emit('dm:changed', { channelId: c.id })
  res.status(201).json(await dmPayload(me, c.id))
})

async function groupAccess(userId: number, channelId: number) {
  const a = await channelAccess(userId, channelId)
  if (a.kind !== 'group_dm') throw bad('This only works in group chats.')
  return a
}

chat.patch('/group-chats/:id', async (req, res) => {
  const a = await groupAccess(req.userId, param(req, 'id'))
  limit('rename', req.userId, 10, 300)
  const { name } = parse(z.object({ name: text(0, 60, 'Name') }), req.body)
  await run('update channels set name = $2 where id = $1', [a.id, name])
  toChannel(a.id).emit('dm:changed', { channelId: a.id })
  await postSystemMessage(a.id, req.userId, 'rename', { name })
  res.json({ ok: true })
})

chat.post('/group-chats/:id/members', async (req, res) => {
  const a = await groupAccess(req.userId, param(req, 'id'))
  const { userIds } = parse(z.object({ userIds: z.array(id).min(1).max(MAX_GROUP) }), req.body)
  await assertAllFriends(req.userId, userIds)
  const now = await rows<{ user_id: number }>('select user_id from channel_members where channel_id = $1', [a.id])
  const fresh = [...new Set(userIds)].filter((u) => !now.some((m) => m.user_id === u))
  if (now.length + fresh.length > MAX_GROUP) throw bad(`Group chats hold up to ${MAX_GROUP} people.`)
  if (fresh.length) await run('insert into channel_members (channel_id, user_id) select $1, unnest($2::bigint[]) on conflict do nothing', [a.id, fresh])
  await Promise.all(fresh.map(syncRooms))
  toChannel(a.id).emit('dm:changed', { channelId: a.id })
  for (const u of fresh) await postSystemMessage(a.id, u, 'join')
  res.json({ ok: true })
})

/** Leave (your own id) or remove someone (only the person who made the group). */
chat.delete('/group-chats/:id/members/:userId', async (req, res) => {
  const a = await groupAccess(req.userId, param(req, 'id'))
  const target = param(req, 'userId')
  if (target !== req.userId && a.ownerId !== req.userId) throw forbidden('Only the person who made this group can remove people.')
  if (!(await run('delete from channel_members where channel_id = $1 and user_id = $2', [a.id, target]))) throw notFound()
  cancelRing(target, a.id)
  removeFromCall(target, { channelId: a.id, notify: target === req.userId ? undefined : 'kicked' })
  await syncRooms(target)
  toUser(target).emit('dm:remove', { channelId: a.id })
  const heir = await one<{ user_id: number }>('select user_id from channel_members where channel_id = $1 order by joined_at, user_id limit 1', [a.id])
  if (!heir) await run('delete from channels where id = $1', [a.id])
  else {
    if (a.ownerId === target) await run('update channels set owner_id = $2 where id = $1', [a.id, heir.user_id])
    await postSystemMessage(a.id, target, 'leave')
    toChannel(a.id).emit('dm:changed', { channelId: a.id })
  }
  res.json({ ok: true })
})

// ---- Messages ----

chat.get('/channels/:id/messages', async (req, res) => {
  const a = await channelAccess(req.userId, param(req, 'id'))
  const q = parse(z.object({ before: id.optional(), after: id.optional(), around: id.optional() }), req.query)
  const older = (from: number, n: number) => rows('select * from messages where channel_id = $1 and id < $2 order by id desc limit $3', [a.id, from, n + 1])
  const newer = (from: number, n: number) => rows('select * from messages where channel_id = $1 and id > $2 order by id limit $3', [a.id, from, n + 1])
  let list: Record<string, any>[]
  let hasOlder = true
  let hasNewer = true
  if (q.around) {
    const half = PAGE / 2
    const [up, down] = await Promise.all([older(q.around + 1, half), newer(q.around, half)])
    hasOlder = up.length > half
    hasNewer = down.length > half
    list = [...up.slice(0, half).reverse(), ...down.slice(0, half)]
  } else if (q.after) {
    const down = await newer(q.after, PAGE)
    hasNewer = down.length > PAGE
    list = down.slice(0, PAGE)
  } else {
    const up = await older(q.before ?? Number.MAX_SAFE_INTEGER, PAGE)
    hasOlder = up.length > PAGE
    hasNewer = q.before !== undefined
    list = up.slice(0, PAGE).reverse()
  }
  const messages = await toMessages(list)
  const page: MessagePage = {
    messages,
    users: await usersById(messages.flatMap((m) => [m.authorId, ...(m.replyTo ? [m.replyTo.authorId] : []), ...m.mentions, ...m.reactions.flatMap((r) => r.userIds)])),
    hasOlder,
    hasNewer,
  }
  if (a.spaceId === null && (await settingsOf(req.userId)).readReceipts) {
    // Read receipts work both ways: you see them only if you share yours.
    const reads = await rows<{ user_id: number; last_read_id: number }>(
      `select st.user_id, st.last_read_id from channel_state st join channel_members cm on cm.channel_id = st.channel_id and cm.user_id = st.user_id join users u on u.id = st.user_id
       where st.channel_id = $1 and st.user_id <> $2 and coalesce((u.settings->>'readReceipts')::boolean, true)`,
      [a.id, req.userId],
    )
    page.reads = Object.fromEntries(reads.map((r) => [r.user_id, r.last_read_id]))
  }
  res.json(page)
})

const content = z.string().max(4000, 'Messages can be up to 4,000 characters.').transform(cleanText)

/** Finds @usernames that belong to people who can see the conversation. */
async function findMentions(a: Access, body: string): Promise<number[]> {
  const names = [...new Set([...body.matchAll(/(?<![\w@])@([a-z0-9_.]{3,20})/gi)].map((m) => m[1].toLowerCase()))].slice(0, 20)
  if (!names.length) return []
  const all = [...names, ...names.map((n) => n.replace(/\.+$/, ''))]
  const r = await rows<{ id: number }>(
    a.spaceId === null
      ? 'select u.id from users u join channel_members m on m.user_id = u.id where m.channel_id = $1 and u.username = any($2)'
      : `select u.id from users u join space_members m on m.user_id = u.id where m.space_id = $1 and u.username = any($2) and ($3 = false or m.role <> 'member')`,
    a.spaceId === null ? [a.id, all] : [a.spaceId, all, a.staffOnly],
  )
  return r.map((x) => x.id)
}

chat.post('/channels/:id/messages', async (req, res) => {
  const a = await channelAccess(req.userId, param(req, 'id'))
  await assertCanPost(req.userId, a)
  limit('message', req.userId, 10, 12, 'You’re sending messages too fast. Take a breath and try again.')
  limit('message-long', req.userId, 200, 600, 'You’re sending a lot of messages. Wait a minute and try again.')
  const input = parse(z.object({ content: content.default(''), nonce: z.string().max(40).optional(), replyTo: id.nullish(), fileIds: z.array(z.uuid()).max(6, 'You can attach up to 6 files.').default([]) }), req.body)
  if (!input.content && !input.fileIds.length) throw bad('Write something first.')
  const message = await insertMessage({ channelId: a.id, authorId: req.userId, content: input.content, replyTo: input.replyTo, fileIds: input.fileIds, mentions: await findMentions(a, input.content) })
  await broadcastMessage(message, input.nonce)
  res.status(201).json(message)
})

async function findMessage(req: { userId: number }, messageId: number) {
  const m = await one('select id, channel_id, author_id, type, content from messages where id = $1', [messageId])
  if (!m) throw notFound('That message was deleted.')
  return { m, a: await channelAccess(req.userId, m.channel_id) }
}

chat.patch('/messages/:id', async (req, res) => {
  const { m, a } = await findMessage(req, param(req, 'id'))
  if (m.author_id !== req.userId || m.type !== 'text') throw forbidden('You can only edit your own messages.')
  await assertCanPost(req.userId, a)
  limit('edit', req.userId, 20, 60)
  const body = parse(z.object({ content }), req.body).content
  if (!body && !(await one('select 1 from files where message_id = $1', [m.id]))) throw bad('Write something, or delete the message instead.')
  await run('update messages set content = $2, mentions = $3, edited_at = now() where id = $1', [m.id, body, await findMentions(a, body)])
  const message = (await getMessage(m.id))!
  toChannel(a.id).emit('message:update', { message })
  res.json(message)
})

chat.delete('/messages/:id', async (req, res) => {
  const { m, a } = await findMessage(req, param(req, 'id'))
  if (m.author_id !== req.userId) {
    if (!isStaff(a.role)) throw forbidden('You can only delete your own messages.')
    const author = await one<{ role: keyof typeof ROLE_RANK }>('select role from space_members where space_id = $1 and user_id = $2', [a.spaceId, m.author_id])
    if (author && ROLE_RANK[author.role] >= ROLE_RANK[a.role!]) throw forbidden('You can’t delete messages from someone with the same role or higher.')
    const [who] = await usersById([m.author_id])
    await audit(a.spaceId, req.userId, 'deleted a message', `by @${who?.username} in #${a.name}`)
  } else if (m.type !== 'text') throw forbidden('This message can’t be deleted.')
  await run('delete from messages where id = $1', [m.id])
  toChannel(a.id).emit('message:delete', { id: m.id, channelId: a.id })
  res.json({ ok: true })
})

const EMOJI = /^(?:\p{Extended_Pictographic}|\p{Regional_Indicator}|[0-9#*]\ufe0f?\u20e3)[\p{Extended_Pictographic}\p{Regional_Indicator}\p{Emoji_Modifier}\ufe0f\u200d]*$/u

for (const method of ['put', 'delete'] as const) {
  chat[method]('/messages/:id/reactions/:emoji', async (req, res) => {
    const { m, a } = await findMessage(req, param(req, 'id'))
    const emoji = String(req.params.emoji)
    if (emoji.length > 24 || !EMOJI.test(emoji)) throw bad('That isn’t an emoji.')
    limit('react', req.userId, 30, 30)
    const on = method === 'put'
    let changed: number
    if (on) {
      if (a.spaceId === null || timedOut(a.timeoutUntil)) await assertCanPost(req.userId, a)
      const kinds = await one<{ n: number }>('select count(distinct emoji)::int as n from reactions where message_id = $1 and emoji <> $2', [m.id, emoji])
      if (kinds!.n >= 20) throw bad('This message has enough different reactions.')
      changed = await run('insert into reactions (message_id, user_id, emoji) values ($1, $2, $3) on conflict do nothing', [m.id, req.userId, emoji])
    } else changed = await run('delete from reactions where message_id = $1 and user_id = $2 and emoji = $3', [m.id, req.userId, emoji])
    if (changed) toChannel(a.id).emit('reaction', { channelId: a.id, messageId: m.id, emoji, userId: req.userId, on })
    res.json({ ok: true })
  })
}

chat.post('/channels/:id/read', async (req, res) => {
  const a = await channelAccess(req.userId, param(req, 'id'))
  const { messageId } = parse(z.object({ messageId: id }), req.body)
  const changed = await markRead(req.userId, a.id, messageId)
  if (changed) {
    const share = a.spaceId === null && (await settingsOf(req.userId)).readReceipts
    ;(share ? toChannel(a.id) : toUser(req.userId)).emit('read', { channelId: a.id, userId: req.userId, messageId })
  }
  res.json({ ok: true })
})

chat.put('/channels/:id/mute', async (req, res) => {
  const a = await channelAccess(req.userId, param(req, 'id'))
  const { muted } = parse(z.object({ muted: z.boolean() }), req.body)
  await run('insert into channel_state (channel_id, user_id, muted) values ($1, $2, $3) on conflict (channel_id, user_id) do update set muted = excluded.muted', [a.id, req.userId, muted])
  if (a.spaceId === null) toUser(req.userId).emit('dm:changed', { channelId: a.id })
  else toUser(req.userId).emit('space:changed', { spaceId: a.spaceId })
  res.json({ ok: true })
})

chat.get('/search', async (req, res) => {
  limit('search', req.userId, 40, 60)
  const q = parse(z.object({ q: text(2, 100, 'Search'), channelId: id.optional(), spaceId: id.optional(), before: id.optional() }), req.query)
  let scope: number[]
  if (q.channelId) scope = [(await channelAccess(req.userId, q.channelId)).id]
  else {
    scope = await visibleChannelIds(req.userId)
    if (q.spaceId) {
      await spaceRole(req.userId, q.spaceId)
      const inSpace = await rows<{ id: number }>('select id from channels where space_id = $1', [q.spaceId])
      scope = scope.filter((c) => inSpace.some((x) => x.id === c))
    }
  }
  const pattern = `%${q.q.replace(/[\\%_]/g, '\\$&')}%`
  const found = await rows(`select * from messages where channel_id = any($1) and type = 'text' and content ilike $2 and id < $3 order by id desc limit 26`, [scope, pattern, q.before ?? Number.MAX_SAFE_INTEGER])
  const messages = await toMessages(found.slice(0, 25))
  res.json({ messages, users: await usersById(messages.map((m) => m.authorId)), hasMore: found.length > 25 })
})

