// Every permission decision about conversations and spaces lives here.
import { DEFAULT_PERMS, DEFAULT_SETTINGS, ROLE_RANK, type ChannelKind, type Role, type SpacePerms, type UserSettings } from '../shared/types.ts'
import { one, rows } from './db.ts'
import { forbidden, notFound } from './http.ts'

export interface Access {
  id: number
  kind: ChannelKind
  name: string
  spaceId: number | null
  ownerId: number | null
  readOnly: boolean
  staffOnly: boolean
  role: Role | null
  perms: SpacePerms
  timeoutUntil: string | null
}

export const isStaff = (role: Role | null) => role !== null && ROLE_RANK[role] >= ROLE_RANK.moderator
export const timedOut = (until: string | null) => until !== null && Date.parse(until) > Date.now()

/** What this person may do in a channel. Throws "not found" when they can't see it, so ids reveal nothing. */
export async function channelAccess(userId: number, channelId: number): Promise<Access> {
  const r = await one(
    `select c.*, s.perms, sm.role, sm.timeout_until, cm.user_id as dm_user
     from channels c
     left join spaces s on s.id = c.space_id
     left join space_members sm on sm.space_id = c.space_id and sm.user_id = $1
     left join channel_members cm on cm.channel_id = c.id and cm.user_id = $1
     where c.id = $2`,
    [userId, channelId],
  )
  const visible = r && (r.space_id === null ? r.dm_user !== null : r.role !== null && (!r.staff_only || isStaff(r.role)))
  if (!visible) throw notFound('That conversation isn’t available.')
  return {
    id: r.id,
    kind: r.kind,
    name: r.name,
    spaceId: r.space_id,
    ownerId: r.owner_id,
    readOnly: r.read_only,
    staffOnly: r.staff_only,
    role: r.role,
    perms: { ...DEFAULT_PERMS, ...r.perms },
    timeoutUntil: r.timeout_until,
  }
}

export async function assertCanPost(userId: number, a: Access) {
  if (a.kind === 'voice') throw forbidden('Voice rooms don’t have a text chat.')
  if (a.kind === 'dm') {
    const other = await one<{ user_id: number }>('select user_id from channel_members where channel_id = $1 and user_id <> $2', [a.id, userId])
    if (!other) throw forbidden('This person no longer has an account.')
    await assertCanDm(userId, other.user_id)
  }
  if (a.spaceId !== null) {
    if (timedOut(a.timeoutUntil)) throw forbidden(`A moderator has paused your messages until ${new Date(a.timeoutUntil!).toUTCString().slice(17, 22)} UTC.`)
    if (a.readOnly && !isStaff(a.role)) throw forbidden('Only moderators can post here.')
  }
}

export async function assertCanCall(userId: number, a: Access) {
  if (a.kind === 'text') throw forbidden('Calls happen in voice rooms.')
  if (a.kind !== 'voice') return assertCanPost(userId, a)
  if (timedOut(a.timeoutUntil)) throw forbidden('A moderator has given you a timeout, so you can’t join voice rooms right now.')
  if (!a.perms.voice && !isStaff(a.role)) throw forbidden('Voice rooms are for moderators only in this space.')
}

export async function isBlockedEitherWay(a: number, b: number) {
  return !!(await one('select 1 from blocks where (blocker_id = $1 and blocked_id = $2) or (blocker_id = $2 and blocked_id = $1)', [a, b]))
}
export async function areFriends(a: number, b: number) {
  return !!(await one('select 1 from friendships where a_id = least($1::bigint, $2::bigint) and b_id = greatest($1::bigint, $2::bigint)', [a, b]))
}
export async function shareSpace(a: number, b: number) {
  return !!(await one('select 1 from space_members x join space_members y on x.space_id = y.space_id where x.user_id = $1 and y.user_id = $2 limit 1', [a, b]))
}

export async function settingsOf(userId: number): Promise<UserSettings> {
  const r = await one('select settings from users where id = $1', [userId])
  return { ...DEFAULT_SETTINGS, ...r?.settings }
}

/** Direct messages are friends-only unless the receiver allows people from shared spaces. */
export async function assertCanDm(from: number, to: number) {
  if (await isBlockedEitherWay(from, to)) throw forbidden('You can’t message this person.')
  if (await areFriends(from, to)) return
  if ((await settingsOf(to)).dmFrom === 'spaces' && (await shareSpace(from, to))) return
  throw forbidden('You can only message people you’re friends with. Send a friend request first.')
}

/** Checks membership and minimum role in a space. */
export async function spaceRole(userId: number, spaceId: number, min: Role = 'member'): Promise<{ role: Role; perms: SpacePerms; name: string; ownerId: number }> {
  const r = await one(
    'select sm.role, s.perms, s.name, s.owner_id from space_members sm join spaces s on s.id = sm.space_id where sm.space_id = $1 and sm.user_id = $2',
    [spaceId, userId],
  )
  if (!r) throw notFound('That space isn’t available.')
  if (ROLE_RANK[r.role as Role] < ROLE_RANK[min]) throw forbidden()
  return { role: r.role, perms: { ...DEFAULT_PERMS, ...r.perms }, name: r.name, ownerId: r.owner_id }
}

export async function visibleChannelIds(userId: number): Promise<number[]> {
  const r = await rows<{ id: number }>(
    `select channel_id as id from channel_members where user_id = $1
     union all
     select c.id from channels c join space_members sm on sm.space_id = c.space_id and sm.user_id = $1
     where not c.staff_only or sm.role <> 'member'`,
    [userId],
  )
  return r.map((x) => x.id)
}
