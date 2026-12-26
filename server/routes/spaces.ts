import { randomBytes } from 'node:crypto'
import { Router } from 'express'
import { z } from 'zod'
import { DEFAULT_PERMS, ROLE_RANK, type AuditEntry, type Invite, type InvitePreview, type PublicSpace, type Role, type SpaceMember } from '../../shared/types.ts'
import { channelAccess, isStaff, spaceRole, timedOut } from '../access.ts'
import { closeCall, removeFromCall } from '../calls.ts'
import { config } from '../config.ts'
import { one, rows, run, tx, type Db } from '../db.ts'
import { deleteFileRow, saveFile } from '../files.ts'
import { bad, forbidden, HttpError, limit, notFound, param, parse, text } from '../http.ts'
import { presenceOf, syncRooms, toSpace, toUser } from '../realtime.ts'
import { audit, listSpaces, usersById } from '../store.ts'
import { imageBody } from './files.ts'

export const spaces = Router()

const spaceName = text(2, 40, 'Name')
const channelName = z
  .string()
  .transform((s) => s.trim().toLowerCase().replace(/\s+/g, '-').replace(/[^\p{L}\p{N}\-_]/gu, '').slice(0, 30))
  .refine((s) => s.length > 0, 'Give the channel a name.')
const roomName = text(1, 30, 'Room name')

const changed = (spaceId: number) => toSpace(spaceId).emit('space:changed', { spaceId })
const membersChanged = (spaceId: number) => toSpace(spaceId).emit('space:members', { spaceId })
const nameOf = async (userId: number) => `@${(await usersById([userId]))[0]?.username ?? 'deleted'}`

spaces.post('/spaces', async (req, res) => {
  limit('new-space', req.userId, 5, 3600, 'You’ve made a lot of spaces. Try again later.')
  const input = parse(z.object({ name: spaceName, description: text(0, 200, 'Description').default(''), isPublic: z.boolean().default(false) }), req.body)
  const owned = await one<{ n: number }>('select count(*)::int as n from spaces where owner_id = $1', [req.userId])
  if (owned!.n >= 20) throw bad('You can own up to 20 spaces.')
  const spaceId = await tx(async (db) => {
    const s = await one<{ id: number }>(
      'insert into spaces (name, description, is_public, owner_id, hue, perms) values ($1, $2, $3, $4, $5, $6) returning id',
      [input.name, input.description, input.isPublic && config.publicSpaces, req.userId, Math.floor(Math.random() * 360), JSON.stringify(DEFAULT_PERMS)],
      db,
    )
    await run(`insert into space_members (space_id, user_id, role) values ($1, $2, 'owner')`, [s!.id, req.userId], db)
    await run(
      `insert into channels (space_id, kind, name, topic, read_only, position) values
       ($1, 'text', 'announcements', 'Important news from the people running this space', true, 0),
       ($1, 'text', 'general', 'Talk about anything', false, 1),
       ($1, 'text', 'homework-help', 'Stuck? Ask here', false, 2),
       ($1, 'voice', 'Study room', '', false, 3),
       ($1, 'voice', 'Hang out', '', false, 4)`,
      [s!.id],
      db,
    )
    return s!.id
  })
  await syncRooms(req.userId)
  res.status(201).json((await listSpaces(req.userId, spaceId))[0])
})

spaces.get('/spaces/:id', async (req, res) => {
  const [space] = await listSpaces(req.userId, param(req, 'id'))
  if (!space) throw notFound('That space isn’t available.')
  res.json(space)
})

spaces.patch('/spaces/:id', async (req, res) => {
  const spaceId = param(req, 'id')
  await spaceRole(req.userId, spaceId, 'admin')
  const input = parse(
    z
      .object({
        name: spaceName,
        description: text(0, 200, 'Description'),
        isPublic: z.boolean(),
        hue: z.number().int().min(0).max(359),
        perms: z.object({ invite: z.boolean(), upload: z.boolean(), voice: z.boolean(), video: z.boolean() }).partial(),
      })
      .partial(),
    req.body,
  )
  if (input.isPublic && !config.publicSpaces) throw forbidden('Public spaces are turned off here.')
  await run(
    `update spaces set name = coalesce($2, name), description = coalesce($3, description), is_public = coalesce($4, is_public), hue = coalesce($5, hue), perms = perms || $6::jsonb where id = $1`,
    [spaceId, input.name ?? null, input.description ?? null, input.isPublic ?? null, input.hue ?? null, JSON.stringify(input.perms ?? {})],
  )
  await audit(spaceId, req.userId, 'changed the space settings', Object.keys(input).join(', '))
  changed(spaceId)
  res.json({ ok: true })
})

spaces.post('/spaces/:id/icon', imageBody, async (req, res) => {
  const spaceId = param(req, 'id')
  await spaceRole(req.userId, spaceId, 'admin')
  limit('avatar', req.userId, 10, 600)
  const old = await one('select icon_id from spaces where id = $1', [spaceId])
  const file = await saveFile({ purpose: 'icon', uploaderId: req.userId, name: 'icon', body: req.body })
  await run('update spaces set icon_id = $2 where id = $1', [spaceId, file.id])
  await deleteFileRow(old!.icon_id)
  changed(spaceId)
  res.json({ icon: file.id })
})

spaces.delete('/spaces/:id', async (req, res) => {
  const spaceId = param(req, 'id')
  await spaceRole(req.userId, spaceId, 'owner')
  const members = await rows<{ user_id: number }>('select user_id from space_members where space_id = $1', [spaceId])
  for (const c of await rows<{ id: number }>('select id from channels where space_id = $1', [spaceId])) closeCall(c.id)
  await run('delete from spaces where id = $1', [spaceId])
  toSpace(spaceId).emit('space:remove', { spaceId, reason: 'deleted' })
  await Promise.all(members.map((m) => syncRooms(m.user_id)))
  res.json({ ok: true })
})

// ---- Channels ----

async function channelInSpace(userId: number, channelId: number) {
  const a = await channelAccess(userId, channelId)
  if (a.spaceId === null) throw notFound()
  await spaceRole(userId, a.spaceId, 'admin')
  return { ...a, spaceId: a.spaceId }
}

async function syncAll(spaceId: number) {
  for (const m of await rows<{ user_id: number }>('select user_id from space_members where space_id = $1', [spaceId])) await syncRooms(m.user_id)
}

spaces.post('/spaces/:id/channels', async (req, res) => {
  const spaceId = param(req, 'id')
  await spaceRole(req.userId, spaceId, 'admin')
  const input = parse(z.object({ kind: z.enum(['text', 'voice']), name: z.string(), topic: text(0, 200, 'Topic').default(''), readOnly: z.boolean().default(false), staffOnly: z.boolean().default(false) }), req.body)
  const name = parse(input.kind === 'text' ? channelName : roomName, input.name)
  const count = await one<{ n: number }>('select count(*)::int as n from channels where space_id = $1', [spaceId])
  if (count!.n >= 50) throw bad('A space can have up to 50 channels.')
  const c = await one<{ id: number }>(
    `insert into channels (space_id, kind, name, topic, read_only, staff_only, position) values ($1, $2, $3, $4, $5, $6, (select coalesce(max(position), 0) + 1 from channels where space_id = $1)) returning id`,
    [spaceId, input.kind, name, input.topic, input.readOnly && input.kind === 'text', input.staffOnly],
  )
  await audit(spaceId, req.userId, input.kind === 'text' ? 'created channel' : 'created voice room', name)
  await syncAll(spaceId)
  changed(spaceId)
  res.status(201).json({ id: c!.id })
})

spaces.patch('/space-channels/:id', async (req, res) => {
  const a = await channelInSpace(req.userId, param(req, 'id'))
  const input = parse(z.object({ name: z.string(), topic: text(0, 200, 'Topic'), readOnly: z.boolean(), staffOnly: z.boolean() }).partial(), req.body)
  const name = input.name === undefined ? null : parse(a.kind === 'text' ? channelName : roomName, input.name)
  await run('update channels set name = coalesce($2, name), topic = coalesce($3, topic), read_only = coalesce($4, read_only), staff_only = coalesce($5, staff_only) where id = $1', [
    a.id,
    name,
    input.topic ?? null,
    a.kind === 'text' ? (input.readOnly ?? null) : false,
    input.staffOnly ?? null,
  ])
  await audit(a.spaceId, req.userId, 'edited channel', name ?? a.name)
  if (input.staffOnly && !a.staffOnly) for (const m of await rows<{ user_id: number }>(`select user_id from space_members where space_id = $1 and role = 'member'`, [a.spaceId])) removeFromCall(m.user_id, { channelId: a.id, notify: 'kicked' })
  await syncAll(a.spaceId)
  changed(a.spaceId)
  res.json({ ok: true })
})

spaces.delete('/space-channels/:id', async (req, res) => {
  const a = await channelInSpace(req.userId, param(req, 'id'))
  const left = await one<{ n: number }>(`select count(*)::int as n from channels where space_id = $1 and kind = 'text' and id <> $2`, [a.spaceId, a.id])
  if (a.kind === 'text' && left!.n === 0) throw bad('A space needs at least one text channel.')
  closeCall(a.id)
  await run('delete from channels where id = $1', [a.id])
  await audit(a.spaceId, req.userId, 'deleted channel', a.name)
  changed(a.spaceId)
  res.json({ ok: true })
})

// ---- Members ----

spaces.get('/spaces/:id/members', async (req, res) => {
  const spaceId = param(req, 'id')
  await spaceRole(req.userId, spaceId)
  const list = await rows('select user_id, role, joined_at, timeout_until from space_members where space_id = $1 order by joined_at limit 1000', [spaceId])
  const ids = list.map((m) => m.user_id)
  res.json({
    members: list.map((m): SpaceMember => ({ userId: m.user_id, role: m.role, joinedAt: m.joined_at, timeoutUntil: timedOut(m.timeout_until) ? m.timeout_until : null })),
    users: await usersById(ids),
    presence: await presenceOf(ids, req.userId),
  })
})

async function addMember(db: Db, spaceId: number, userId: number) {
  if (await one('select 1 from space_bans where space_id = $1 and user_id = $2', [spaceId, userId], db)) throw forbidden('You can’t join this space.')
  const added = await run('insert into space_members (space_id, user_id) values ($1, $2) on conflict do nothing', [spaceId, userId], db)
  if (added) {
    // Old messages shouldn't show up as unread for a new member.
    await run(
      `insert into channel_state (channel_id, user_id, last_read_id)
       select c.id, $2, coalesce((select max(id) from messages where channel_id = c.id), 0) from channels c where c.space_id = $1
       on conflict (channel_id, user_id) do update set last_read_id = excluded.last_read_id`,
      [spaceId, userId],
      db,
    )
  }
  return added > 0
}

async function afterJoin(spaceId: number, userId: number) {
  await syncRooms(userId)
  changed(spaceId)
  membersChanged(spaceId)
}

async function removeMember(spaceId: number, userId: number, reason: 'left' | 'kicked' | 'banned') {
  await run('delete from space_members where space_id = $1 and user_id = $2', [spaceId, userId])
  removeFromCall(userId, { spaceId, notify: reason === 'left' ? undefined : 'kicked' })
  toUser(userId).emit('space:remove', { spaceId, reason })
  await syncRooms(userId)
  changed(spaceId)
  membersChanged(spaceId)
}

spaces.post('/spaces/:id/leave', async (req, res) => {
  const spaceId = param(req, 'id')
  const { role } = await spaceRole(req.userId, spaceId)
  if (role === 'owner') throw bad('You own this space. Make someone else the owner first, or delete the space.')
  await removeMember(spaceId, req.userId, 'left')
  res.json({ ok: true })
})

/** Checks that the person acting outranks the person they act on. */
async function outranks(req: { userId: number }, spaceId: number, target: number, min: Role) {
  if (target === req.userId) throw bad('You can’t do that to yourself.')
  const [me, them] = [await spaceRole(req.userId, spaceId, min), await spaceRole(target, spaceId)]
  if (ROLE_RANK[me.role] <= ROLE_RANK[them.role]) throw forbidden('This person has the same role as you or a higher one.')
  return { me, them }
}

spaces.patch('/spaces/:id/members/:userId', async (req, res) => {
  const [spaceId, target] = [param(req, 'id'), param(req, 'userId')]
  const input = parse(z.object({ role: z.enum(['owner', 'admin', 'moderator', 'member']).optional(), timeoutMinutes: z.number().int().min(0).max(7 * 1440).optional() }), req.body)
  if (input.role) {
    const { me } = await outranks(req, spaceId, target, 'admin')
    if (input.role === 'owner') {
      if (me.role !== 'owner') throw forbidden('Only the owner can hand over a space.')
      await tx(async (db) => {
        await run(`update space_members set role = 'admin' where space_id = $1 and user_id = $2`, [spaceId, req.userId], db)
        await run(`update space_members set role = 'owner', timeout_until = null where space_id = $1 and user_id = $2`, [spaceId, target], db)
        await run('update spaces set owner_id = $2 where id = $1', [spaceId, target], db)
      })
    } else {
      if (ROLE_RANK[input.role] >= ROLE_RANK[me.role]) throw forbidden('You can only give roles below your own.')
      await run('update space_members set role = $3 where space_id = $1 and user_id = $2', [spaceId, target, input.role])
    }
    await audit(spaceId, req.userId, `made someone ${input.role}`, await nameOf(target))
    if (input.role === 'member') {
      for (const c of await rows<{ id: number }>('select id from channels where space_id = $1 and staff_only', [spaceId])) removeFromCall(target, { channelId: c.id, notify: 'kicked' })
    }
    await syncRooms(target)
  }
  if (input.timeoutMinutes !== undefined) {
    await outranks(req, spaceId, target, 'moderator')
    await run(`update space_members set timeout_until = case when $3 = 0 then null else now() + make_interval(mins => $3) end where space_id = $1 and user_id = $2`, [spaceId, target, input.timeoutMinutes])
    if (input.timeoutMinutes) removeFromCall(target, { spaceId, notify: 'kicked' })
    await audit(spaceId, req.userId, input.timeoutMinutes ? `gave a ${input.timeoutMinutes}-minute timeout` : 'ended a timeout', await nameOf(target))
  }
  changed(spaceId)
  membersChanged(spaceId)
  res.json({ ok: true })
})

spaces.delete('/spaces/:id/members/:userId', async (req, res) => {
  const [spaceId, target] = [param(req, 'id'), param(req, 'userId')]
  await outranks(req, spaceId, target, 'moderator')
  await removeMember(spaceId, target, 'kicked')
  await audit(spaceId, req.userId, 'removed', await nameOf(target))
  res.json({ ok: true })
})

spaces.get('/spaces/:id/bans', async (req, res) => {
  const spaceId = param(req, 'id')
  await spaceRole(req.userId, spaceId, 'moderator')
  const list = await rows<{ user_id: number; created_at: string }>('select user_id, created_at from space_bans where space_id = $1 order by created_at desc', [spaceId])
  res.json({ bans: list.map((b) => ({ userId: b.user_id, createdAt: b.created_at })), users: await usersById(list.map((b) => b.user_id)) })
})

spaces.put('/spaces/:id/bans/:userId', async (req, res) => {
  const [spaceId, target] = [param(req, 'id'), param(req, 'userId')]
  await outranks(req, spaceId, target, 'moderator')
  await run('insert into space_bans (space_id, user_id, banned_by) values ($1, $2, $3) on conflict do nothing', [spaceId, target, req.userId])
  await removeMember(spaceId, target, 'banned')
  await audit(spaceId, req.userId, 'banned', await nameOf(target))
  res.json({ ok: true })
})

spaces.delete('/spaces/:id/bans/:userId', async (req, res) => {
  const [spaceId, target] = [param(req, 'id'), param(req, 'userId')]
  await spaceRole(req.userId, spaceId, 'moderator')
  await run('delete from space_bans where space_id = $1 and user_id = $2', [spaceId, target])
  await audit(spaceId, req.userId, 'unbanned', await nameOf(target))
  res.json({ ok: true })
})

spaces.get('/spaces/:id/audit', async (req, res) => {
  const spaceId = param(req, 'id')
  await spaceRole(req.userId, spaceId, 'moderator')
  const list = await rows('select * from audit_log where space_id = $1 order by id desc limit 100', [spaceId])
  res.json({
    entries: list.map((e): AuditEntry => ({ id: e.id, actorId: e.actor_id, action: e.action, target: e.target, createdAt: e.created_at })),
    users: await usersById(list.map((e) => e.actor_id).filter((x) => x !== null)),
  })
})

// ---- Invites ----

const toInvite = (r: Record<string, any>): Invite => ({ code: r.code, spaceId: r.space_id, createdBy: r.created_by, expiresAt: r.expires_at, maxUses: r.max_uses, uses: r.uses })

spaces.post('/spaces/:id/invites', async (req, res) => {
  const spaceId = param(req, 'id')
  const { role, perms } = await spaceRole(req.userId, spaceId)
  if (!perms.invite && !isStaff(role)) throw forbidden('Only moderators can invite people to this space.')
  limit('invite', req.userId, 20, 3600)
  const input = parse(z.object({ hours: z.number().int().min(1).max(720).default(24), maxUses: z.number().int().min(1).max(1000).nullish() }), req.body)
  const code = randomBytes(9).toString('base64url').replace(/[-_]/g, 'x').slice(0, 10)
  const r = await one(`insert into invites (code, space_id, created_by, expires_at, max_uses) values ($1, $2, $3, now() + make_interval(hours => $4), $5) returning *`, [code, spaceId, req.userId, input.hours, input.maxUses ?? null])
  res.status(201).json(toInvite(r!))
})

spaces.get('/spaces/:id/invites', async (req, res) => {
  const spaceId = param(req, 'id')
  await spaceRole(req.userId, spaceId, 'moderator')
  const list = await rows('select * from invites where space_id = $1 and expires_at > now() and (max_uses is null or uses < max_uses) order by created_at desc', [spaceId])
  res.json({ invites: list.map(toInvite), users: await usersById(list.map((i) => i.created_by).filter((x) => x !== null)) })
})

spaces.delete('/invites/:code', async (req, res) => {
  const inv = await one('select space_id from invites where code = $1', [req.params.code])
  if (!inv) throw notFound()
  await spaceRole(req.userId, inv.space_id, 'moderator')
  await run('delete from invites where code = $1', [req.params.code])
  res.json({ ok: true })
})

const dead = () => new HttpError(404, 'This invite has expired or been used up. Ask for a new link.', 'invite_dead')

spaces.get('/invites/:code', async (req, res) => {
  limit('invite-look', req.userId, 30, 300)
  const r = await one(
    `select i.code, i.expires_at, s.id, s.name, s.description, s.icon_id, s.hue, (select count(*)::int from space_members where space_id = s.id) as member_count,
       exists (select 1 from space_members where space_id = s.id and user_id = $2) as joined
     from invites i join spaces s on s.id = i.space_id where i.code = $1 and i.expires_at > now() and (i.max_uses is null or i.uses < i.max_uses)`,
    [req.params.code, req.userId],
  )
  if (!r) throw dead()
  const out: InvitePreview = { code: r.code, expiresAt: r.expires_at, alreadyMember: r.joined, space: { id: r.id, name: r.name, description: r.description, icon: r.icon_id, hue: r.hue, memberCount: r.member_count } }
  res.json(out)
})

spaces.post('/invites/:code/join', async (req, res) => {
  limit('join', req.userId, 20, 600)
  const spaceId = await tx(async (db) => {
    const inv = await one('select space_id from invites where code = $1 and expires_at > now() and (max_uses is null or uses < max_uses) for update', [req.params.code], db)
    if (!inv) throw dead()
    if (await addMember(db, inv.space_id, req.userId)) await run('update invites set uses = uses + 1 where code = $1', [req.params.code], db)
    return inv.space_id as number
  })
  await afterJoin(spaceId, req.userId)
  res.json((await listSpaces(req.userId, spaceId))[0])
})

// ---- Public spaces ----

spaces.get('/discover', async (req, res) => {
  if (!config.publicSpaces) return void res.json([])
  limit('discover', req.userId, 60, 60)
  const { q } = parse(z.object({ q: z.string().max(60).default('') }), req.query)
  const list = await rows(
    `select s.*, (select count(*)::int from space_members where space_id = s.id) as member_count, exists (select 1 from space_members where space_id = s.id and user_id = $1) as joined
     from spaces s where s.is_public and (s.name ilike $2 or s.description ilike $2) and not exists (select 1 from space_bans where space_id = s.id and user_id = $1)
     order by member_count desc, s.id limit 60`,
    [req.userId, `%${q.replace(/[\\%_]/g, '\\$&')}%`],
  )
  res.json(list.map((s): PublicSpace => ({ id: s.id, name: s.name, description: s.description, icon: s.icon_id, hue: s.hue, memberCount: s.member_count, joined: s.joined })))
})

spaces.post('/spaces/:id/join', async (req, res) => {
  limit('join', req.userId, 20, 600)
  const spaceId = param(req, 'id')
  if (!config.publicSpaces || !(await one('select 1 from spaces where id = $1 and is_public', [spaceId]))) throw notFound('That space isn’t open to everyone.')
  await tx((db) => addMember(db, spaceId, req.userId))
  await afterJoin(spaceId, req.userId)
  res.json((await listSpaces(req.userId, spaceId))[0])
})

