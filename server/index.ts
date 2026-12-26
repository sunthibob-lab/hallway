import { createServer } from 'node:http'
import { createApp } from './app.ts'
import { config } from './config.ts'
import { migrate, pool, run } from './db.ts'
import { cleanUp } from './files.ts'
import { io, startRealtime } from './realtime.ts'

await migrate()
if (config.adminUsername) {
  const found = await run('update users set is_admin = true where username = $1', [config.adminUsername])
  if (!found) console.warn(`ADMIN_USERNAME is "${config.adminUsername}", but that account doesn't exist yet. Sign up with it, then restart the server.`)
}

const server = createServer(createApp())
startRealtime(server)
server.listen(config.port, () => console.log(`Hallway is running on port ${config.port}`))

const tidy = () => cleanUp().catch((err) => console.error('Clean-up failed:', err.message))
tidy()
setInterval(tidy, 3600_000).unref()

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    io.close()
    server.close(() => pool.end().then(() => process.exit(0)))
    setTimeout(() => process.exit(0), 5000).unref()
  })
}
