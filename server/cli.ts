// npm run cli -- make-admin <username>
import { migrate, pool, run } from './db.ts'

const [command, name] = process.argv.slice(2)
const username = name?.toLowerCase().replace(/^@/, '')
await migrate()
if ((command === 'make-admin' || command === 'remove-admin') && username) {
  const n = await run('update users set is_admin = $2 where username = $1', [username, command === 'make-admin'])
  console.log(n ? `Done: ${command} @${username}` : `No account named @${username}`)
} else console.log('Usage:\n  npm run cli -- make-admin <username>\n  npm run cli -- remove-admin <username>')
await pool.end()
