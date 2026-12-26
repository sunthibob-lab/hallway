import type { CallMeta, Message } from '../shared/types.ts'
import { one, run, tx } from './db.ts'
import { toChannel } from './realtime.ts'
import { toMessages, usersById } from './store.ts'

/** Sends a stored message to everyone in the conversation. */
export async function broadcastMessage(message: Message, nonce?: string) {
  const [user] = await usersById([message.authorId])
  toChannel(message.channelId).emit('message:new', { message, user, nonce })
}

export async function insertMessage(m: {
  channelId: number
  authorId: number
  type?: Message['type']
  content?: string
  meta?: unknown
  replyTo?: number | null
  mentions?: number[]
  fileIds?: string[]
}): Promise<Message> {
  const row = await tx(async (db) => {
    const r = (await one(
      `insert into messages (channel_id, author_id, type, content, meta, reply_to, mentions)
       values ($1, $2, $3, $4, $5, (select id from messages where id = $6 and channel_id = $1), $7) returning *`,
      [m.channelId, m.authorId, m.type ?? 'text', m.content ?? '', m.meta ? JSON.stringify(m.meta) : null, m.replyTo ?? null, m.mentions ?? []],
      db,
    ))!
    if (m.fileIds?.length) {
      await run(`update files set message_id = $1 where id = any($2) and uploader_id = $3 and channel_id = $4 and message_id is null and purpose = 'attachment'`, [r.id, m.fileIds, m.authorId, m.channelId], db)
    }
    await run('update channels set last_message_at = $2 where id = $1', [m.channelId, r.created_at], db)
    await markRead(m.authorId, m.channelId, r.id, db)
    return r
  })
  return (await toMessages([row]))[0]
}

export function markRead(userId: number, channelId: number, messageId: number, db?: Parameters<typeof run>[2]) {
  return run(
    `insert into channel_state (channel_id, user_id, last_read_id) values ($1, $2, $3)
     on conflict (channel_id, user_id) do update set last_read_id = excluded.last_read_id where channel_state.last_read_id < excluded.last_read_id`,
    [channelId, userId, messageId],
    db,
  )
}

export async function postSystemMessage(channelId: number, authorId: number, type: Message['type'], meta?: CallMeta | { name?: string }) {
  await broadcastMessage(await insertMessage({ channelId, authorId, type, meta }))
}
