import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { befriend, Client, sleep, startServer } from './helpers.ts'

let server: Awaited<ReturnType<typeof startServer>>
let ana: Client, ben: Client, cam: Client, dee: Client
let dm: number

before(async () => {
  server = await startServer(4101, { RATE_LIMIT_SCALE: '20', RING_SECONDS: '2', TURN_URLS: 'turn:turn.example.com:3478', TURN_SECRET: 's3cret', ADMIN_USERNAME: 'dee' })
  ;[ana, ben, cam, dee] = [await Client.signUp(server.url, 'ana'), await Client.signUp(server.url, 'ben'), await Client.signUp(server.url, 'cam'), await Client.signUp(server.url, 'dee')]
  await Promise.all([ana, ben, cam].map((c) => c.connect()))
})
after(async () => {
  for (const c of [ana, ben, cam, dee]) c?.socket?.disconnect()
  await server.stop()
})

test('accounts: age, weak passwords, duplicates and wrong passwords are refused', async () => {
  const x = new Client(server.url, 'x')
  const base = { username: 'newkid', password: 'purple giraffe lamp', birthYear: 2010, birthMonth: 1 }
  assert.equal((await x.req('POST', '/register', { ...base, birthYear: new Date().getFullYear() - 10 })).status, 403)
  assert.equal((await x.req('POST', '/register', { ...base, password: 'password123' })).status, 400)
  assert.equal((await x.req('POST', '/register', { ...base, username: 'ANA' })).status, 409)
  assert.equal((await x.req('POST', '/register', { ...base, username: 'a b' })).status, 400)
  assert.equal((await x.req('POST', '/login', { username: 'ana', password: 'nope nope' })).status, 401)
  assert.equal((await x.req('POST', '/login', { username: 'ghost', password: 'nope nope' })).status, 401)
  assert.equal((await x.req('GET', '/bootstrap')).status, 401)
  assert.equal((await x.req('POST', '/login', { username: '@Ana', password: 'purple giraffe lamp' })).status, 200)
  assert.equal((await x.req('GET', '/bootstrap')).body.me.username, 'ana')
})

test('accounts: the session cookie is protected and other sites are refused', async () => {
  const x = new Client(server.url, 'x')
  const r = await x.req('POST', '/login', { username: 'ana', password: 'purple giraffe lamp' })
  assert.match(r.headers.getSetCookie()[0], /HttpOnly; SameSite=Lax/)
  assert.equal((await ana.req('PATCH', '/me', { bio: 'x' }, { Origin: 'https://evil.example' })).status, 403)
})

test('accounts: a recovery key resets the password once and ends old sessions', async () => {
  const eve = await Client.signUp(server.url, 'eve')
  await eve.connect()
  const other = new Client(server.url, 'eve2')
  assert.equal((await other.req('POST', '/recover', { username: 'eve', recoveryKey: 'AAAAA-AAAAA-AAAAA-AAAAA', password: 'fresh new words' })).status, 400)
  const r = await other.ok('POST', '/recover', { username: 'eve', recoveryKey: eve.recoveryKey.toLowerCase(), password: 'fresh new words' })
  assert.notEqual(r.recoveryKey, eve.recoveryKey)
  await eve.waitFor('session:ended')
  assert.equal((await eve.req('GET', '/bootstrap')).status, 401)
  assert.equal((await other.req('POST', '/recover', { username: 'eve', recoveryKey: eve.recoveryKey, password: 'fresh new words 2' })).status, 400)
})

test('friends: strangers cannot message; requests, accepting and live updates work', async () => {
  assert.equal((await ana.req('POST', '/dms', { userId: ben.id })).status, 403)
  assert.equal((await ana.req('GET', `/users/${ben.id}`)).status, 404)
  await ana.ok('POST', '/friends', { username: '@Ben' })
  assert.equal((await ben.waitFor('friends', (e) => e.note?.kind === 'request')).state.incoming[0], ana.id)
  assert.equal((await ana.req('POST', '/friends', { username: 'ben' })).status, 400)
  await ben.ok('POST', `/friends/${ana.id}/accept`)
  const e = await ana.waitFor('friends', (x) => x.note?.kind === 'accepted')
  assert.deepEqual(e.state.friends, [ben.id])
  assert.equal(e.presence[ben.id].status, 'online')
  dm = (await ana.ok('POST', '/dms', { userId: ben.id })).channel.id
  assert.equal((await ben.ok('POST', '/dms', { userId: ana.id })).channel.id, dm)
})

test('messages: arrive live; edit, react, reply, search, read and delete', async () => {
  ben.clear()
  const m = await ana.ok('POST', `/channels/${dm}/messages`, { content: 'Hi @ben, chemistry at 4?', nonce: 'n1' })
  const got = await ben.waitFor('message:new')
  assert.equal(got.message.content, 'Hi @ben, chemistry at 4?')
  assert.deepEqual(got.message.mentions, [ben.id])
  assert.equal((await ben.ok('GET', `/dms/${dm}`)).channel.unread, 1)
  ana.socket.emit('typing', { channelId: dm })
  await ben.waitFor('typing')
  await ben.ok('PUT', `/messages/${m.id}/reactions/${encodeURIComponent('👍')}`)
  await ana.waitFor('reaction', (r) => r.emoji === '👍' && r.on)
  assert.equal((await ben.req('PUT', `/messages/${m.id}/reactions/hello`)).status, 400)
  const reply = await ben.ok('POST', `/channels/${dm}/messages`, { content: 'yes 100% _sure_', replyTo: m.id })
  assert.equal(reply.replyTo.id, m.id)
  assert.equal((await ben.req('PATCH', `/messages/${m.id}`, { content: 'hacked' })).status, 403)
  await ana.ok('PATCH', `/messages/${m.id}`, { content: 'Hi, chemistry at 5?' })
  assert.ok((await ben.waitFor('message:update')).message.editedAt)
  assert.equal((await ana.ok('GET', '/search?q=CHEMIS')).messages.length, 1)
  assert.equal((await ana.ok('GET', '/search?q=0%25%20_')).messages.length, 1)
  assert.equal((await cam.ok('GET', '/search?q=chemis')).messages.length, 0)
  // Replying already counts as reading, so use a message Ben hasn't answered.
  const next = await ana.ok('POST', `/channels/${dm}/messages`, { content: 'great' })
  await ben.ok('POST', `/channels/${dm}/read`, { messageId: next.id })
  await ana.waitFor('read', (r) => r.userId === ben.id && r.messageId === next.id)
  assert.equal((await ana.ok('GET', `/channels/${dm}/messages`)).reads[ben.id], next.id)
  assert.equal((await ben.req('DELETE', `/messages/${m.id}`)).status, 403)
  await ana.ok('DELETE', `/messages/${m.id}`)
  await ben.waitFor('message:delete', (d) => d.id === m.id)
  assert.equal((await ben.ok('GET', `/channels/${dm}/messages`)).messages.find((x: any) => x.id === reply.id).replyTo, null)
})

test('messages: outsiders see nothing, live or by id', async () => {
  cam.clear()
  await ana.ok('POST', `/channels/${dm}/messages`, { content: 'private' })
  await sleep(150)
  assert.equal(cam.saw('message:new'), false)
  assert.equal((await cam.req('GET', `/channels/${dm}/messages`)).status, 404)
  assert.equal((await cam.req('POST', `/channels/${dm}/messages`, { content: 'x' })).status, 404)
})

test('messages: paging goes back, forward and around a message', async () => {
  const ids: number[] = []
  for (let i = 0; i < 70; i++) ids.push((await ana.ok('POST', `/channels/${dm}/messages`, { content: `line ${i}` })).id)
  const last = await ana.ok('GET', `/channels/${dm}/messages`)
  assert.equal(last.messages.length, 50)
  assert.deepEqual([last.hasOlder, last.hasNewer], [true, false])
  const older = await ana.ok('GET', `/channels/${dm}/messages?before=${last.messages[0].id}`)
  assert.ok(older.messages.at(-1).id < last.messages[0].id)
  assert.equal(older.hasOlder, false)
  const around = await ana.ok('GET', `/channels/${dm}/messages?around=${ids[35]}`)
  assert.ok(around.messages.some((m: any) => m.id === ids[35]) && around.hasOlder && around.hasNewer)
  const after = await ana.ok('GET', `/channels/${dm}/messages?after=${ids[60]}`)
  assert.equal(after.messages.length, 9)
  assert.equal(after.hasNewer, false)
})

test('files: only allowed types, only for members, and photo locations are removed', async () => {
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
  const f = await ana.ok('POST', `/channels/${dm}/files?name=dot.png&w=1&h=1`, png)
  assert.equal((await ben.req('GET', `/files/${f.id}`)).status, 404) // not sent yet
  const m = await ana.ok('POST', `/channels/${dm}/messages`, { fileIds: [f.id] })
  assert.equal(m.attachments[0].mime, 'image/png')
  const got = await ben.req('GET', `/files/${f.id}`)
  assert.deepEqual(got.body, png)
  assert.equal((await cam.req('GET', `/files/${f.id}`)).status, 404)
  assert.equal((await ben.req('GET', `/files/${f.id}`, undefined, { Range: 'bytes=0-3' })).status, 206)
  assert.equal((await ana.req('POST', `/channels/${dm}/files?name=run.exe`, Buffer.from('MZ'))).status, 400)
  assert.equal((await ana.req('POST', `/channels/${dm}/files?name=page.html`, Buffer.from('<script>'))).status, 400)
  assert.equal((await cam.req('POST', `/channels/${dm}/files?name=a.png`, png)).status, 404)
  assert.equal((await ana.req('POST', `/channels/${dm}/files?name=big.pdf`, Buffer.alloc(9 * 1024 * 1024))).status, 413)
  const exif = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0, 10]), Buffer.from('GPS-HERE'), Buffer.from([0xff, 0xda, 0, 2, 1, 2, 3, 0xff, 0xd9])])
  const j = await ana.ok('POST', `/channels/${dm}/files?name=me.jpg`, exif)
  assert.equal(((await ana.req('GET', `/files/${j.id}`)).body as Buffer).includes('GPS'), false)
})

test('group chats: friends only, live to everyone, leaving works', async () => {
  assert.equal((await ana.req('POST', '/group-chats', { name: 'Lab', userIds: [ben.id, cam.id] })).status, 403)
  await befriend(ana, cam)
  const g = (await ana.ok('POST', '/group-chats', { name: 'Lab group', userIds: [ben.id, cam.id] })).channel
  await cam.waitFor('dm:changed', (e) => e.channelId === g.id)
  cam.clear()
  await ben.ok('POST', `/channels/${g.id}/messages`, { content: 'hey all' })
  await cam.waitFor('message:new', (e) => e.message.content === 'hey all')
  assert.equal((await ben.req('DELETE', `/group-chats/${g.id}/members/${cam.id}`)).status, 403)
  await cam.ok('DELETE', `/group-chats/${g.id}/members/${cam.id}`)
  assert.equal((await cam.req('GET', `/channels/${g.id}/messages`)).status, 404)
  cam.clear()
  await ben.ok('POST', `/channels/${g.id}/messages`, { content: 'cam left' })
  await sleep(100)
  assert.equal(cam.saw('message:new'), false)
})

test('spaces: invites, roles, read-only and staff channels, timeouts, bans', async () => {
  const s = await ana.ok('POST', '/spaces', { name: 'Robotics Club' })
  const ch = (name: string) => s.channels.find((c: any) => c.name === name).id
  assert.equal((await ben.req('GET', `/spaces/${s.id}`)).status, 404)
  assert.equal((await ben.req('POST', `/spaces/${s.id}/join`)).status, 404)
  const inv = await ana.ok('POST', `/spaces/${s.id}/invites`, { hours: 1, maxUses: 1 })
  assert.equal((await ben.ok('GET', `/invites/${inv.code}`)).space.name, 'Robotics Club')
  await ben.ok('POST', `/invites/${inv.code}/join`)
  assert.equal((await cam.req('POST', `/invites/${inv.code}/join`)).status, 404)
  assert.equal((await ben.req('POST', `/channels/${ch('announcements')}/messages`, { content: 'x' })).status, 403)
  ben.clear()
  const msg = await ana.ok('POST', `/channels/${ch('general')}/messages`, { content: 'welcome' })
  await ben.waitFor('message:new', (e) => e.message.id === msg.id)
  assert.equal((await ben.req('DELETE', `/messages/${msg.id}`)).status, 403)
  assert.equal((await ben.req('PATCH', `/spaces/${s.id}`, { name: 'Mine now' })).status, 403)

  const staff = await ana.ok('POST', `/spaces/${s.id}/channels`, { kind: 'text', name: 'Mod Room!', staffOnly: true })
  ben.clear()
  await ana.ok('POST', `/channels/${staff.id}/messages`, { content: 'secret' })
  await sleep(100)
  assert.equal(ben.saw('message:new'), false)
  assert.equal((await ben.req('GET', `/channels/${staff.id}/messages`)).status, 404)
  await ana.ok('PATCH', `/spaces/${s.id}/members/${ben.id}`, { role: 'moderator' })
  await ana.ok('POST', `/channels/${staff.id}/messages`, { content: 'welcome mod' })
  await ben.waitFor('message:new', (e) => e.message.content === 'welcome mod')
  assert.equal((await ben.req('PATCH', `/spaces/${s.id}/members/${ana.id}`, { timeoutMinutes: 5 })).status, 403)

  const inv2 = await ben.ok('POST', `/spaces/${s.id}/invites`, { hours: 1 })
  await cam.ok('POST', `/invites/${inv2.code}/join`)
  await ben.ok('PATCH', `/spaces/${s.id}/members/${cam.id}`, { timeoutMinutes: 5 })
  assert.equal((await cam.req('POST', `/channels/${ch('general')}/messages`, { content: 'x' })).status, 403)
  assert.equal((await cam.join(ch('Study room'))).ok, false)
  await ben.ok('PATCH', `/spaces/${s.id}/members/${cam.id}`, { timeoutMinutes: 0 })
  assert.equal((await cam.join(ch('Study room'))).ok, true)
  const spam = await cam.ok('POST', `/channels/${ch('general')}/messages`, { content: 'spam' })
  await ben.ok('POST', '/reports', { messageId: spam.id, reason: 'spam' })
  assert.equal((await cam.req('GET', `/spaces/${s.id}/reports`)).status, 403)
  assert.equal((await ben.ok('GET', `/spaces/${s.id}/reports`)).reports[0].snapshot, 'spam')
  await ben.ok('DELETE', `/messages/${spam.id}`)
  await ben.ok('PUT', `/spaces/${s.id}/bans/${cam.id}`)
  await cam.waitFor('call:removed', (e) => e.reason === 'kicked')
  await cam.waitFor('space:remove', (e) => e.reason === 'banned')
  assert.equal((await cam.req('POST', `/invites/${inv2.code}/join`)).status, 403)
  assert.ok((await ana.ok('GET', `/spaces/${s.id}/audit`)).entries.some((e: any) => e.action === 'banned'))
  // Owner can hand over, then leave.
  assert.equal((await ana.req('POST', `/spaces/${s.id}/leave`)).status, 400)
  await ana.ok('PATCH', `/spaces/${s.id}/members/${ben.id}`, { role: 'owner' })
  await ana.ok('POST', `/spaces/${s.id}/leave`)
  assert.equal((await ben.ok('GET', `/spaces/${s.id}`)).myRole, 'owner')
})

test('public spaces: listed and open to join', async () => {
  const s = await cam.ok('POST', '/spaces', { name: 'Chess', isPublic: true })
  assert.ok((await ben.ok('GET', '/discover?q=che')).some((x: any) => x.id === s.id))
  await ben.ok('POST', `/spaces/${s.id}/join`)
  assert.equal((await ben.ok('GET', `/spaces/${s.id}`)).memberCount, 2)
})

test('calls: ring, answer, pass signals, hang up, and leave a record', async () => {
  for (const c of [ana, ben, cam]) c.clear()
  const a = await ana.join(dm, { camera: true })
  assert.equal(a.ok, true)
  assert.match(a.data.ice.iceServers.at(-1).username, /^\d+:/)
  assert.equal((await ben.waitFor('call:ring')).from.id, ana.id)
  assert.equal(cam.saw('call:ring'), false)
  assert.equal((await cam.join(dm)).ok, false)
  const b = await ben.join(dm)
  await ana.waitFor('call:state', (s) => s.participants.length === 2 && s.ringing.length === 0)
  ben.socket.emit('call:signal', { to: ana.id, toSid: a.data.sid, data: { type: 'offer', sdp: 'v=0' } })
  assert.equal((await ana.waitFor('call:signal')).fromSid, b.data.sid)
  ben.socket.emit('call:update', { muted: true })
  await ana.waitFor('call:state', (s) => s.participants.find((p: any) => p.userId === ben.id)?.muted)
  ben.socket.emit('call:leave')
  await ana.waitFor('call:end', (e) => e.reason === 'ended')
  const rec = await ana.waitFor('message:new', (e) => e.message.type === 'call')
  assert.equal(rec.message.meta.missed, false)
})

test('calls: declining, not answering, and hanging up early', async () => {
  ana.clear(); ben.clear()
  await ana.join(dm)
  await ben.waitFor('call:ring')
  ben.socket.emit('call:decline', { channelId: dm })
  await ana.waitFor('call:end', (e) => e.reason === 'declined')
  ana.clear(); ben.clear()
  await ana.join(dm)
  await ana.waitFor('call:end', (e) => e.reason === 'no-answer', 4000)
  assert.equal((await ana.waitFor('message:new', (e) => e.message.type === 'call')).message.meta.missed, true)
  ana.clear(); ben.clear()
  await ana.join(dm)
  await ben.waitFor('call:ring')
  ana.socket.emit('call:leave')
  await ben.waitFor('call:ring-stop')
})

test('calls: a short connection drop does not end the call', async () => {
  ana.clear(); ben.clear()
  const a = await ana.join(dm)
  await ben.join(dm)
  ana.socket.disconnect()
  await ben.waitFor('call:state', (s) => s.participants.some((p: any) => p.userId === ana.id && p.away))
  await ana.connect()
  const r = await new Promise<any>((res) => ana.socket.emit('call:resume', { channelId: dm, sid: a.data.sid }, res as any))
  assert.equal(r.ok, true)
  ben.clear()
  ana.socket.emit('call:update', { muted: true })
  await ben.waitFor('call:state', (s) => s.participants.every((p: any) => !p.away))
  ana.socket.emit('call:leave')
  await ben.waitFor('call:end')
})

test('calls: joining from another tab moves the call there', async () => {
  ana.clear(); ben.clear()
  await ana.join(dm)
  await ben.join(dm)
  const tab = new Client(server.url, 'ana-tab')
  tab.cookie = ana.cookie
  await tab.connect()
  assert.equal((await tab.join(dm)).ok, true)
  await ana.waitFor('call:removed', (e) => e.reason === 'moved')
  ana.socket.emit('call:leave') // the old tab no longer controls the call
  await sleep(150)
  assert.equal(ben.saw('call:end'), false)
  tab.socket.emit('call:leave')
  await ben.waitFor('call:end')
  tab.socket.disconnect()
})

test('blocking stops messages, calls and requests both ways', async () => {
  await ben.ok('PUT', `/blocks/${ana.id}`)
  assert.equal((await ana.req('POST', `/channels/${dm}/messages`, { content: 'x' })).status, 403)
  assert.equal((await ana.join(dm)).ok, false)
  assert.equal((await ana.req('POST', '/friends', { username: 'ben' })).status, 403)
  await ben.ok('DELETE', `/blocks/${ana.id}`)
})

test('privacy: invisible looks offline, last-active and requests can be hidden', async () => {
  await befriend(ana, ben)
  ben.clear()
  await ana.ok('PATCH', '/me', { statusPref: 'invisible' })
  const p = await ben.waitFor('presence', (e) => e.userId === ana.id)
  assert.deepEqual([p.status, p.lastActive], ['offline', null])
  await ana.ok('PATCH', '/me', { statusPref: 'online', settings: { requestsFrom: 'nobody' } })
  assert.equal((await dee.req('POST', '/friends', { username: 'ana' })).status, 403)
})

test('admin tools are hidden from everyone else', async () => {
  assert.equal((await ana.req('GET', '/admin/overview')).status, 404)
  assert.equal((await dee.req('GET', '/admin/overview')).status, 404) // signed up after start: not an admin until a restart
})

test('deleting an account removes the person and their messages', async () => {
  const zed = await Client.signUp(server.url, 'zed')
  const s = await zed.ok('POST', '/spaces', { name: 'Zed space' })
  const inv = await zed.ok('POST', `/spaces/${s.id}/invites`, {})
  await ben.ok('POST', `/invites/${inv.code}/join`)
  await zed.ok('POST', `/channels/${s.channels[1].id}/messages`, { content: 'bye' })
  assert.equal((await zed.req('POST', '/me/delete', { current: 'wrong one' })).status, 400)
  await zed.ok('POST', '/me/delete', { current: 'purple giraffe lamp' })
  assert.equal((await ben.ok('GET', `/spaces/${s.id}`)).myRole, 'owner')
  assert.equal((await ben.ok('GET', `/channels/${s.channels[1].id}/messages`)).messages.length, 0)
})

test('rate limits stop password guessing and message spam', async () => {
  const strict = await startServer(4102)
  const kid = await Client.signUp(strict.url, 'kid')
  const codes: number[] = []
  for (let i = 0; i < 10; i++) codes.push((await new Client(strict.url, 'g').req('POST', '/login', { username: 'kid', password: `guess ${i} word` })).status)
  assert.equal(codes.at(-1), 429)
  const s = await kid.ok('POST', '/spaces', { name: 'Kids' })
  const sent = []
  for (let i = 0; i < 14; i++) sent.push((await kid.req('POST', `/channels/${s.channels[1].id}/messages`, { content: 'spam' })).status)
  assert.ok(sent.includes(201) && sent.includes(429))
  await strict.stop()
})
