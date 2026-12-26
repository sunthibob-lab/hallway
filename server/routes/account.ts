import { Router } from 'express'
import { z } from 'zod'
import { checkPasswordStrength, COOKIE, hashPassword, hashRecoveryKey, newRecoveryKey, requireAuth, startSession, verifyPassword } from '../auth.ts'
import { config, iceConfig, publicConfig } from '../config.ts'
import { one, rows, run, tx } from '../db.ts'
import { deleteFileRow, saveFile } from '../files.ts'
import { bad, forbidden, HttpError, limit, parse, text } from '../http.ts'
import { broadcastPresence, broadcastUser, endSockets, presenceOf, sendFriends, sendMe, setStatusPref, toChannel, toSpace, toUser } from '../realtime.ts'
import { friendState, getMe, listDms, listSpaces, usersById } from '../store.ts'
import { callsIn, removeFromCall } from '../calls.ts'
import { imageBody } from './files.ts'
import type { Bootstrap } from '../../shared/types.ts'

export const publicAccount = Router()
export const account = Router()

const RESERVED = new Set(['admin', 'administrator', 'moderator', 'mod', 'staff', 'support', 'help', 'system', 'hallway', 'everyone', 'here', 'teacher', 'principal'])
const username = z
  .string()
  .transform((s) => s.trim().toLowerCase().replace(/^@/, ''))
  .refine((s) => /^[a-z0-9_.]{3,20}$/.test(s), 'Usernames are 3–20 characters: letters, numbers, dots and underscores.')
const password = z.string().max(200)

publicAccount.get('/config', (_req, res) => {
  res.json(publicConfig())
})

publicAccount.post('/register', async (req, res) => {
  if (!config.signupsOpen) throw forbidden('New accounts are closed right now.')
  // A whole class can share one school address, so this limit is generous.
  limit('register', req.ip!, 150, 3600, 'Too many new accounts from this network. Try again later.')
  const input = parse(
    z.object({ username, displayName: z.string().default(''), password, birthYear: z.number().int().min(1900).max(2100), birthMonth: z.number().int().min(1).max(12), signupCode: z.string().default('') }),
    req.body,
  )
  // The birth month is only used for this check. It is never stored.
  const now = new Date()
  const age = now.getFullYear() - input.birthYear - (now.getMonth() + 1 <= input.birthMonth ? 1 : 0)
  if (age < config.minAge) throw new HttpError(403, 'Sorry, you can’t create an account right now.', 'age')
  if (config.signupCode && input.signupCode.trim() !== config.signupCode) throw bad('That sign-up code isn’t right. Ask the person who shared Hallway with you.')
  if (RESERVED.has(input.username)) throw bad('That username is reserved. Pick another one.')
  checkPasswordStrength(input.password, input.username)
  const displayName = parse(text(1, 32, 'Display name'), input.displayName || input.username)
  const recoveryKey = newRecoveryKey()
  const user = await one<{ id: number }>(
    `insert into users (username, display_name, password_hash, recovery_hash, hue) values ($1, $2, $3, $4, $5) on conflict (username) do nothing returning id`,
    [input.username, displayName, await hashPassword(input.password), hashRecoveryKey(recoveryKey), Math.floor(Math.random() * 360)],
  )
  if (!user) throw new HttpError(409, 'That username is taken. Try another one.', 'taken')
  await startSession(req, res, user.id)
  res.status(201).json({ recoveryKey })
})

publicAccount.post('/login', async (req, res) => {
  const input = parse(z.object({ username: z.string().max(40), password }), req.body)
  const name = input.username.trim().toLowerCase().replace(/^@/, '')
  const tooMany = 'Too many tries. Wait a few minutes, or use your recovery key.'
  limit('login-ip', req.ip!, 300, 900, tooMany)
  limit('login-name', `${name}|${req.ip}`, 8, 600, tooMany)
  limit('login-total', name, 40, 900, tooMany)
  const user = await one('select id, password_hash, suspended_at from users where username = $1', [name])
  if (!(await verifyPassword(input.password, user?.password_hash))) throw new HttpError(401, 'That username and password don’t match.')
  if (user!.suspended_at) throw forbidden('This account has been suspended by a Hallway administrator.')
  await startSession(req, res, user!.id)
  res.json({ ok: true })
})

publicAccount.post('/recover', async (req, res) => {
  const input = parse(z.object({ username, recoveryKey: z.string().max(60), password }), req.body)
  limit('recover', `${input.username}|${req.ip}`, 6, 900, 'Too many tries. Wait a few minutes.')
  limit('recover-ip', req.ip!, 60, 900, 'Too many tries. Wait a few minutes.')
  const user = await one('select id, suspended_at from users where username = $1 and recovery_hash = $2', [input.username, hashRecoveryKey(input.recoveryKey)])
  if (!user) throw bad('That username and recovery key don’t match.')
  if (user.suspended_at) throw forbidden('This account has been suspended by a Hallway administrator.')
  checkPasswordStrength(input.password, input.username)
  const recoveryKey = newRecoveryKey()
  await tx(async (db) => {
    await run('update users set password_hash = $2, recovery_hash = $3 where id = $1', [user.id, await hashPassword(input.password), hashRecoveryKey(recoveryKey)], db)
    await run('delete from sessions where user_id = $1', [user.id], db)
  })
  endSockets(user.id, 'Your password was changed.')
  await startSession(req, res, user.id)
  res.json({ recoveryKey })
})

publicAccount.post('/logout', requireAuth, async (req, res) => {
  await run('delete from sessions where token_hash = $1', [req.sessionHash])
  endSockets(req.userId, 'You logged out.', { only: req.sessionHash })
  res.clearCookie(COOKIE, { path: '/' }).json({ ok: true })
})

/** Everything the app needs to draw itself, in one request. */
account.get('/bootstrap', async (req, res) => {
  const me = req.userId
  const [profile, friends, dms, spaces] = await Promise.all([getMe(me), friendState(me), listDms(me), listSpaces(me)])
  const known = [me, ...friends.friends, ...friends.incoming, ...friends.outgoing, ...friends.blocked, ...dms.flatMap((d) => d.memberIds)]
  const calls = callsIn([...dms, ...spaces.flatMap((s) => s.channels)].map((c) => c.id))
  known.push(...calls.flatMap((c) => c.participants.map((p) => p.userId)))
  const body: Bootstrap = {
    me: profile,
    users: await usersById(known),
    presence: await presenceOf([...new Set([me, ...friends.friends, ...dms.flatMap((d) => d.memberIds)])], me),
    friends,
    dms,
    spaces,
    calls,
    config: publicConfig(),
  }
  res.json(body)
})

account.get('/ice', (req, res) => {
  limit('ice', req.userId, 30, 600)
  res.json(iceConfig())
})

account.patch('/me', async (req, res) => {
  limit('profile', req.userId, 60, 300)
  const input = parse(
    z
      .object({
        displayName: text(1, 32, 'Display name'),
        bio: text(0, 190, 'About me'),
        hue: z.number().int().min(0).max(359),
        statusPref: z.enum(['online', 'dnd', 'invisible']),
        settings: z
          .object({
            dmFrom: z.enum(['friends', 'spaces']),
            requestsFrom: z.enum(['everyone', 'spaces', 'nobody']),
            readReceipts: z.boolean(),
            showTyping: z.boolean(),
            showLastActive: z.boolean(),
            filterLanguage: z.boolean(),
            hideIp: z.boolean(),
          })
          .partial(),
      })
      .partial(),
    req.body,
  )
  await run(
    `update users set display_name = coalesce($2, display_name), bio = coalesce($3, bio), hue = coalesce($4, hue),
       status_pref = coalesce($5, status_pref), settings = settings || $6::jsonb where id = $1`,
    [req.userId, input.displayName ?? null, input.bio ?? null, input.hue ?? null, input.statusPref ?? null, JSON.stringify(input.settings ?? {})],
  )
  if (input.statusPref) await setStatusPref(req.userId, input.statusPref)
  else if (input.settings?.showLastActive !== undefined) await broadcastPresence(req.userId, true)
  if (input.displayName !== undefined || input.hue !== undefined) await broadcastUser(req.userId)
  await sendMe(req.userId)
  res.json(await getMe(req.userId))
})

account.post('/me/avatar', imageBody, async (req, res) => {
  limit('avatar', req.userId, 10, 600)
  const old = await one('select avatar_id from users where id = $1', [req.userId])
  const file = await saveFile({ purpose: 'avatar', uploaderId: req.userId, name: 'avatar', body: req.body })
  await run('update users set avatar_id = $2 where id = $1', [req.userId, file.id])
  await deleteFileRow(old!.avatar_id)
  await Promise.all([broadcastUser(req.userId), sendMe(req.userId)])
  res.json({ avatar: file.id })
})

account.delete('/me/avatar', async (req, res) => {
  const old = await one('select avatar_id from users where id = $1', [req.userId])
  await run('update users set avatar_id = null where id = $1', [req.userId])
  await deleteFileRow(old!.avatar_id)
  await Promise.all([broadcastUser(req.userId), sendMe(req.userId)])
  res.json({ ok: true })
})

async function confirmPassword(userId: number, given: unknown) {
  limit('confirm-password', userId, 8, 600, 'Too many tries. Wait a few minutes.')
  const r = await one('select username, password_hash from users where id = $1', [userId])
  if (!(await verifyPassword(parse(password, given), r!.password_hash))) throw bad('Your current password isn’t right.')
  return r!.username as string
}

account.post('/me/password', async (req, res) => {
  const name = await confirmPassword(req.userId, req.body?.current)
  const next = parse(password, req.body?.next)
  checkPasswordStrength(next, name)
  await run('update users set password_hash = $2 where id = $1', [req.userId, await hashPassword(next)])
  await run('delete from sessions where user_id = $1 and token_hash <> $2', [req.userId, req.sessionHash])
  endSockets(req.userId, 'Your password was changed.', { except: req.sessionHash })
  res.json({ ok: true })
})

account.post('/me/recovery-key', async (req, res) => {
  await confirmPassword(req.userId, req.body?.current)
  const recoveryKey = newRecoveryKey()
  await run('update users set recovery_hash = $2 where id = $1', [req.userId, hashRecoveryKey(recoveryKey)])
  res.json({ recoveryKey })
})

account.get('/me/sessions', async (req, res) => {
  const list = await rows('select token_hash, label, last_used_at, created_at from sessions where user_id = $1 and expires_at > now() order by last_used_at desc', [req.userId])
  res.json(list.map((s) => ({ label: s.label, lastUsedAt: s.last_used_at, createdAt: s.created_at, current: s.token_hash === req.sessionHash })))
})

account.post('/me/sessions/end-others', async (req, res) => {
  const count = await run('delete from sessions where user_id = $1 and token_hash <> $2', [req.userId, req.sessionHash])
  endSockets(req.userId, 'You were logged out from another device.', { except: req.sessionHash })
  res.json({ count })
})

/** Deletes the account and everything the person wrote. Their spaces pass to the next most senior member. */
account.post('/me/delete', async (req, res) => {
  await confirmPassword(req.userId, req.body?.current)
  const me = req.userId
  const friends = (await friendState(me)).friends
  const dms = await listDms(me)
  removeFromCall(me)
  const spaces = await tx(async (db) => {
    const all = await rows('select space_id from space_members where user_id = $1', [me], db)
    for (const s of await rows('select id from spaces where owner_id = $1', [me], db)) {
      const heir = await one(
        `select user_id from space_members where space_id = $1 and user_id <> $2
         order by case role when 'admin' then 0 when 'moderator' then 1 else 2 end, joined_at limit 1`,
        [s.id, me],
        db,
      )
      if (heir) {
        await run('update spaces set owner_id = $2 where id = $1', [s.id, heir.user_id], db)
        await run(`update space_members set role = 'owner' where space_id = $1 and user_id = $2`, [s.id, heir.user_id], db)
      } else await run('delete from spaces where id = $1', [s.id], db)
    }
    await run(`delete from channels where kind = 'dm' and id in (select channel_id from channel_members where user_id = $1)`, [me], db)
    await run('delete from users where id = $1', [me], db)
    return all.map((x) => x.space_id as number)
  })
  endSockets(me, 'Your account was deleted.')
  for (const f of friends) await sendFriends(f)
  for (const d of dms) d.kind === 'dm' ? d.memberIds.forEach((u) => toUser(u).emit('dm:remove', { channelId: d.id })) : toChannel(d.id).emit('dm:changed', { channelId: d.id })
  for (const s of spaces) {
    toSpace(s).emit('space:changed', { spaceId: s })
    toSpace(s).emit('space:members', { spaceId: s })
  }
  res.clearCookie(COOKIE, { path: '/' }).json({ ok: true })
})
