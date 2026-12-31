import { DatabaseSync } from 'node:sqlite'

export function openHealth(file) {
  const db = new DatabaseSync(file)

  db.exec(`PRAGMA busy_timeout=2000;
    CREATE TABLE IF NOT EXISTS probes(
      model TEXT PRIMARY KEY,
      status TEXT NOT NULL,
      until_ms INTEGER NOT NULL,
      ticket INTEGER NOT NULL
    )`)

  const claim = db.prepare(`
    INSERT INTO probes VALUES (?, 'RUNNING', ?, 1)
    ON CONFLICT(model) DO UPDATE SET
      status='RUNNING',
      until_ms=excluded.until_ms,
      ticket=ticket+1
    WHERE until_ms <= ?
    RETURNING ticket`)

  const save = db.prepare(`
    UPDATE probes SET status=?, until_ms=?
    WHERE model=?
      AND ticket=?
      AND status='RUNNING'
      AND until_ms>?`)

  const read = db.prepare(
    'SELECT status, until_ms FROM probes WHERE model=?'
  )

  return {
    claim(model) {
      const now = Date.now()

      return claim.get(
        model,
        now + 240000,
        now
      )?.ticket ?? null
    },

    finish(model, ticket, result) {
      const now = Date.now()
      const s = result.status
      const wait = result.retryAfterMs

      const delay = s === 'OK'
        ? 3600000
        : s === 'RATE_LIMIT'
          ? Math.max(
              900000,
              Number.isSafeInteger(wait) && wait > 0
                ? wait
                : 0
            )
          : 1800000

      if (!Number.isSafeInteger(now + delay)) {
        throw Error('INVALID_DELAY')
      }

      if (!save.run(
        s,
        now + delay,
        model,
        ticket,
        now
      ).changes) {
        throw Error('STALE_PROBE')
      }
    },

    get(model) {
      return read.get(model) ?? null
    },

    close() {
      db.close()
    }
  }
}