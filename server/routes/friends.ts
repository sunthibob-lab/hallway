import { Router } from 'express'
import { z } from 'zod'
import type { UserProfile } from '../../shared/types.ts'
import { areFriends, isBlockedEitherWay, settingsOf, shareSpace } from '../access.ts'
import { cancelRing, removeFromCall } from '../calls.ts'
import { one, rows, run, tx } from '../db.ts'
import { bad, forbidden, HttpError, id, limit, notFound, param, parse } from '../http.ts'
import { broadcastPresence, presenceOf, sendFriends, toUser as live } from '../realtime.ts'
import { toUser, USER_COLS } from '../store.ts'

export const friends = Router()

async function befriend(a: number, b: number) {
  await tx(async (db) => {
    await run('delete from friend_requests where (from_id = $1 and to_id = $2) or (from_id = $2 and to_id = $1)', [a, b], db)
    await run('insert into friendships (a_id, b_id) values (least($1::bigint, $2::bigint), greatest($1::bigint, $2::bigint)) on conflict do nothing', [a, b], db)
  })
}

friends.post('/friends', async (req, res) => {
  limit('friend-request', req.userId, 20, 3600, 'You’ve sent a lot of friend requests. Try again later.')
  const input = parse(z.object({ username: z.string().max(40).optional(), userId: id.optional() }), req.body)
  const name = input.username?.trim().toLowerCase().replace(/^@/, '')
  const them = await one<{ id: number }>('select id from users where suspended_at is null and (username = $1 or id = $2)', [name ?? null, input.userId ?? null])
  if (!them) throw notFound('No one here uses that username. Check the spelling.')
  const me = req.userId
  if (them.id === me) throw bad('That’s you!')
  if (await areFriends(me, them.id)) throw bad('You’re already friends.')
  const refused = forbidden('This person isn’t accepting friend requests from you.')
  if (await one('select 1 from blocks where blocker_id = $1 and blocked_id = $2', [me, them.id])) throw bad('You’ve blocked this person. Unblock them first.')
  if (await isBlockedEitherWay(me, them.id)) throw refused
  if (await one('select 1 from friend_requests where from_id = $1 and to_id = $2', [them.id, me])) {
    // They already asked: this is a yes.
    await befriend(me, them.id)
    await Promise.all([sendFriends(me), sendFriends(them.id, { kind: 'accepted', userId: me })])
    return void res.json({ status: 'friends' })
  }
  const { requestsFrom } = await settingsOf(them.id)
  if (requestsFrom === 'nobody' || (requestsFrom === 'spaces' && !(await shareSpace(me, them.id)))) throw refused
  const added = await run('insert into friend_requests (from_id, to_id) values ($1, $2) on conflict do nothing', [me, them.id])
  if (!added) throw bad('You’ve already sent a request to this person.')
  await Promise.all([sendFriends(me), sendFriends(them.id, { kind: 'request', userId: me })])
  res.json({ status: 'sent' })
})

friends.post('/friends/:id/accept', async (req, res) => {
  const other = param(req, 'id')
  if (!(await one('select 1 from friend_requests where from_id = $1 and to_id = $2', [other, req.userId]))) throw notFound('That friend request is no longer there.')
  await befriend(req.userId, other)
  await Promise.all([sendFriends(req.userId), sendFriends(other, { kind: 'accepted', userId: req.userId })])
  res.json({ ok: true })
})

/** Unfriend, decline or cancel: whichever applies. */
async function unlink(a: number, b: number) {
  await run('delete from friend_requests where (from_id = $1 and to_id = $2) or (from_id = $2 and to_id = $1)', [a, b])
  await run('delete from friendships where a_id = least($1::bigint, $2::bigint) and b_id = greatest($1::bigint, $2::bigint)', [a, b])
}

friends.delete('/friends/:id', async (req, res) => {
  const other = param(req, 'id')
  await unlink(req.userId, other)
  await Promise.all([sendFriends(req.userId), sendFriends(other)])
  res.json({ ok: true })
})

friends.put('/blocks/:id', async (req, res) => {
  const other = param(req, 'id')
  if (other === req.userId) throw bad('You can’t block yourself.')
  if (!(await one('select 1 from users where id = $1', [other]))) throw notFound()
  await run('insert into blocks (blocker_id, blocked_id) values ($1, $2) on conflict do nothing', [req.userId, other])
  await unlink(req.userId, other)
  const dm = await one<{ id: number }>('select id from channels where dm_key = $1', [dmKey(req.userId, other)])
  if (dm) {
    cancelRing(req.userId, dm.id)
    removeFromCall(req.userId, { channelId: dm.id })
    removeFromCall(other, { channelId: dm.id, notify: 'lost' })
  }
  live(other).emit('presence', { userId: req.userId, status: 'offline', lastActive: null })
  await Promise.all([sendFriends(req.userId), sendFriends(other)])
  res.json({ ok: true })
})

friends.delete('/blocks/:id', async (req, res) => {
  await run('delete from blocks where blocker_id = $1 and blocked_id = $2', [req.userId, param(req, 'id')])
  await broadcastPresence(req.userId, true)
  await sendFriends(req.userId)
  res.json({ ok: true })
})

export const dmKey = (a: number, b: number) => `${Math.min(a, b)}:${Math.max(a, b)}`

friends.get('/users/:id', async (req, res) => {
  limit('profile-view', req.userId, 120, 60)
  const other = param(req, 'id')
  const me = req.userId
  // Profiles are visible only to people with some connection, so nobody can crawl the member list.
  const known =
    other === me ||
    req.isAdmin ||
    (await one(
      `select 1 from friendships where a_id = least($1::bigint, $2::bigint) and b_id = greatest($1::bigint, $2::bigint)
       union all select 1 from friend_requests where (from_id = $1 and to_id = $2) or (from_id = $2 and to_id = $1)
       union all select 1 from space_members x join space_members y on x.space_id = y.space_id where x.user_id = $1 and y.user_id = $2
       union all select 1 from channel_members x join channel_members y on x.channel_id = y.channel_id where x.user_id = $1 and y.user_id = $2
       union all select 1 from blocks where blocker_id = $1 and blocked_id = $2
       limit 1`,
      [me, other],
    ))
  const u = known ? await one(`select ${USER_COLS}, u.bio, u.created_at from users u where u.id = $1`, [other]) : undefined
  if (!u) throw new HttpError(404, 'This profile isn’t available.')
  const mutualSpaces = await rows<{ id: number; name: string }>(
    `select s.id, s.name from spaces s join space_members x on x.space_id = s.id and x.user_id = $1 join space_members y on y.space_id = s.id and y.user_id = $2 order by s.name`,
    [me, other],
  )
  const mutual = await one<{ n: number }>(
    `with f as (select case when a_id = $1 then b_id else a_id end as id from friendships where a_id = $1 or b_id = $1),
          g as (select case when a_id = $2 then b_id else a_id end as id from friendships where a_id = $2 or b_id = $2)
     select count(*)::int as n from f join g using (id)`,
    [me, other],
  )
  const profile: UserProfile = { ...toUser(u), bio: u.bio, createdAt: u.created_at, mutualSpaces: other === me ? [] : mutualSpaces, mutualFriends: other === me ? 0 : mutual!.n }
  res.json({ profile, presence: (await presenceOf([other], me))[other] })
})
