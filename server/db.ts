import pg from 'pg'
import { config } from './config.ts'
import { migrations, optionalSearchIndex } from './migrations.ts'

pg.types.setTypeParser(20, Number) // bigint: our ids never get near 2^53
pg.types.setTypeParser(1016 as number, (v) => (v === '{}' ? [] : v.slice(1, -1).split(',').map(Number)))
pg.types.setTypeParser(1184, (v) => new Date(v).toISOString())

export const pool = new pg.Pool({
  connectionString: config.databaseUrl,
  max: 10,
  ssl: config.databaseSsl || undefined,
})
pool.on('error', (err) => console.error('Database connection dropped:', err.message))

export type Db = Pick<pg.PoolClient, 'query'>
type Row = Record<string, any>

export const rows = async <T extends Row = Row>(sql: string, params: unknown[] = [], db: Db = pool): Promise<T[]> =>
  (await db.query(sql, params)).rows as T[]
export const one = async <T extends Row = Row>(sql: string, params: unknown[] = [], db: Db = pool): Promise<T | undefined> =>
  (await rows<T>(sql, params, db))[0]
export const run = async (sql: string, params: unknown[] = [], db: Db = pool): Promise<number> =>
  (await db.query(sql, params)).rowCount ?? 0

export async function tx<T>(fn: (db: Db) => Promise<T>): Promise<T> {
  const client = await pool.connect()
  try {
    await client.query('begin')
    const out = await fn(client)
    await client.query('commit')
    return out
  } catch (err) {
    await client.query('rollback').catch(() => {})
    throw err
  } finally {
    client.release()
  }
}

export async function migrate() {
  await tx(async (db) => {
    // One server migrates at a time, even if several start together.
    await db.query('select pg_advisory_xact_lock(4852601)')
    await db.query('create table if not exists schema_version (version int primary key, applied_at timestamptz not null default now())')
    const done = (await one<{ v: number }>('select coalesce(max(version), 0)::int as v from schema_version', [], db))!.v
    for (let i = done; i < migrations.length; i++) {
      await db.query(migrations[i])
      await db.query('insert into schema_version (version) values ($1)', [i + 1])
      console.log(`Database migration ${i + 1} applied`)
    }
  })
  await pool.query(optionalSearchIndex).catch((err) => console.warn('Search index not created (search still works):', err.message))
}
