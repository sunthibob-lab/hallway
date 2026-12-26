import { Router, type NextFunction, type Request, type Response } from 'express'
import { z } from 'zod'
import type { AuditEntry, Report } from '../../shared/types.ts'
import { channelAccess, isStaff, spaceRole } from '../access.ts'
import { hashRecoveryKey, newRecoveryKey } from '../auth.ts'
import { removeFromCall } from '../calls.ts'
import { one, rows, run } from '../db.ts'
import { bad, forbidden, id, limit, notFound, param, parse, text } from '../http.ts'
import { endSockets, io, toChannel, toUser } from '../realtime.ts'
import { audit, toUser as userShape, USER_COLS, usersById } from '../store.ts'

export const moderation = Router()

export const REASONS = ['bullying', 'spam', 'sexual', 'violence', 'self-harm', 'privacy', 'impersonation', 'other'] as const

moderation.post('/reports', async (req, res) => {
  limit('report', req.userId, 15, 3600, 'You’ve sent a lot of reports. Thank you. Please try again later.')
  const input = parse(z.object({ messageId: id.optional(), userId: id.optional(), spaceId: id.optional(), reason: z.enum(REASONS), details: text(0, 1000, 'Details').default('') }), req.body)
  let target = input.userId
  let spaceId: number | null = null
  let channelId: number | null = null
  let snapshot = ''
  if (input.messageId) {
    const m = await one('select * from messages where id = $1', [input.messageId])
    if (!m) throw notFound('That message was already deleted.')
    const a = await channelAccess(req.userId, m.channel_id)
    const files = await rows<{ name: string }>('select name from files where message_id = $1', [m.id])
    target = m.author_id
    spaceId = a.spaceId
    channelId = a.id
    // Kept with the report so deleting the message doesn't hide what happened.
    snapshot = [m.content, ...files.map((f) => `[file: ${f.name}]`)].filter(Boolean).join('\n').slice(0, 4000)
  } else if (input.spaceId) {
    await spaceRole(req.userId, input.spaceId)
    spaceId = input.spaceId
  }
  if (!target || !(await one('select 1 from users where id = $1', [target]))) throw bad('Choose who you’re reporting.')
  if (target === req.userId) throw bad('You can’t report yourself.')
  await run('insert into reports (reporter_id, target_id, space_id, channel_id, message_id, reason, details, snapshot) values ($1,$2,$3,$4,$5,$6,$7,$8)', [req.userId, target, spaceId, channelId, input.messageId ?? null, input.reason, input.details, snapshot])

  const admins = await rows<{ id: number }>('select id from users where is_admin')
  for (const a of admins) toUser(a.id).emit('report:new', { spaceId: null })
  if (spaceId) {
    for (const s of await rows<{ user_id: number }>(`select user_id from space_members where space_id = $1 and role <> 'member' and user_id <> $2`, [spaceId, target])) toUser(s.user_id).emit('report:new', { spaceId })
  }
  res.status(201).json({ ok: true })
})

const REPORT_SQL = `select r.*, s.name as space_name from reports r left join spaces s on s.id = r.space_id`
async function reportPayload(list: Record<string, any>[], showReporter: boolean) {
  if (!showReporter) for (const r of list) r.reporter_id = null
  return {
    reports: list.map((r): Report => ({
      id: r.id, reporterId: r.reporter_id, targetId: r.target_id, spaceId: r.space_id, spaceName: r.space_name, messageId: r.message_id, channelId: r.channel_id,
      reason: r.reason, details: r.details, snapshot: r.snapshot, status: r.status, createdAt: r.created_at, handledBy: r.handled_by,
    })),
    users: await usersById(list.flatMap((r) => [r.reporter_id, r.target_id, r.handled_by]).filter((x) => x !== null)),
  }
}

/** Space moderators see reports from their space, except reports about a moderator: only Hallway admins see those. */
moderation.get('/spaces/:id/reports', async (req, res) => {
  const spaceId = param(req, 'id')
  await spaceRole(req.userId, spaceId, 'moderator')
  res.json(
    await reportPayload(
      await rows(
        `${REPORT_SQL} left join space_members sm on sm.space_id = r.space_id and sm.user_id = r.target_id
         where r.space_id = $1 and coalesce(sm.role, 'member') = 'member' order by (r.status = 'open') desc, r.id desc limit 100`,
        [spaceId],
      ),
      false, // Moderators are students too, so they don't see who sent a report.
    ),
  )
})

moderation.patch('/reports/:id', async (req, res) => {
  const r = await one('select * from reports where id = $1', [param(req, 'id')])
  if (!r) throw notFound()
  const { status } = parse(z.object({ status: z.enum(['open', 'resolved', 'dismissed']) }), req.body)
  if (!req.isAdmin) {
    if (r.space_id === null) throw notFound()
    await spaceRole(req.userId, r.space_id, 'moderator')
    const target = await one('select role from space_members where space_id = $1 and user_id = $2', [r.space_id, r.target_id])
    if (isStaff(target?.role ?? null)) throw forbidden()
  }
  await run(`update reports set status = $2, handled_by = $3, handled_at = now() where id = $1`, [r.id, status, req.userId])
  await audit(r.space_id, req.userId, `marked a report ${status}`, `#${r.id}`)
  res.json({ ok: true })
})

// ---- Hallway administrators ----

const adminOnly = (req: Request, _res: Response, next: NextFunction) => {
  if (!req.isAdmin) throw notFound()
  next()
}

moderation.get('/admin/overview', adminOnly, async (_req, res) => {
  const stats = await one(
    `select (select count(*)::int from users) as users, (select count(*)::int from users where last_active_at > now() - interval '7 days') as active,
       (select count(*)::int from messages where created_at > now() - interval '1 day') as messages, (select count(*)::int from spaces) as spaces, (select count(*)::int from reports where status = 'open') as reports`,
  )
  res.json({ ...stats, connected: io.engine.clientsCount })
})

moderation.get('/admin/reports', adminOnly, async (_req, res) => {
  res.json(await reportPayload(await rows(`${REPORT_SQL} order by (r.status = 'open') desc, r.id desc limit 200`), true))
})

moderation.get('/admin/users', adminOnly, async (req, res) => {
  const { q } = parse(z.object({ q: z.string().max(40).default('') }), req.query)
  const list = await rows(
    `select ${USER_COLS}, u.suspended_at, u.is_admin, u.created_at, (select count(*)::int from reports where target_id = u.id) as report_count
     from users u where u.username like $1 order by u.suspended_at desc nulls last, report_count desc, u.id desc limit 30`,
    [`%${q.trim().toLowerCase().replace(/^@/, '').replace(/[\\%_]/g, '\\$&')}%`],
  )
  res.json(list.map((u) => ({ ...userShape(u), suspended: u.suspended_at !== null, isAdmin: u.is_admin, createdAt: u.created_at, reports: u.report_count })))
})

async function adminTarget(req: Request) {
  const target = param(req, 'id')
  const u = await one('select id, username, is_admin from users where id = $1', [target])
  if (!u) throw notFound()
  if (u.is_admin) throw forbidden('Administrators can’t be changed here.')
  return u as { id: number; username: string }
}

moderation.put('/admin/users/:id/suspended', adminOnly, async (req, res) => {
  const u = await adminTarget(req)
  const { suspended } = parse(z.object({ suspended: z.boolean() }), req.body)
  await run('update users set suspended_at = case when $2 then now() end where id = $1', [u.id, suspended])
  if (suspended) {
    await run('delete from sessions where user_id = $1', [u.id])
    removeFromCall(u.id)
    endSockets(u.id, 'This account has been suspended by a Hallway administrator.')
  }
  await audit(null, req.userId, suspended ? 'suspended' : 'unsuspended', `@${u.username}`)
  res.json({ ok: true })
})

/** For someone who lost both password and recovery key, after checking who they are in person. */
moderation.post('/admin/users/:id/recovery-key', adminOnly, async (req, res) => {
  const u = await adminTarget(req)
  const recoveryKey = newRecoveryKey()
  await run('update users set recovery_hash = $2 where id = $1', [u.id, hashRecoveryKey(recoveryKey)])
  await audit(null, req.userId, 'issued a new recovery key for', `@${u.username}`)
  res.json({ recoveryKey })
})

/** Lets an admin remove a reported message from a conversation they are not part of. */
moderation.delete('/admin/reports/:id/message', adminOnly, async (req, res) => {
  const r = await one('select message_id, channel_id from reports where id = $1', [param(req, 'id')])
  if (!r?.message_id) throw notFound('That message is already gone.')
  await run('delete from messages where id = $1', [r.message_id])
  toChannel(r.channel_id).emit('message:delete', { id: r.message_id, channelId: r.channel_id })
  await audit(null, req.userId, 'deleted a reported message', `report #${req.params.id}`)
  res.json({ ok: true })
})

moderation.get('/admin/audit', adminOnly, async (_req, res) => {
  const list = await rows('select * from audit_log where space_id is null order by id desc limit 100')
  res.json({
    entries: list.map((e): AuditEntry => ({ id: e.id, actorId: e.actor_id, action: e.action, target: e.target, createdAt: e.created_at })),
    users: await usersById(list.map((e) => e.actor_id).filter((x) => x !== null)),
  })
})
