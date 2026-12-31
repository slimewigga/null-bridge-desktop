import { DatabaseSync } from 'node:sqlite';
import { summarize } from './telemetry.mjs';

export function openAttempts(file) {
  const db = new DatabaseSync(file);

  try {
    db.exec(`
      PRAGMA busy_timeout = 5000;
      PRAGMA synchronous = FULL;

      CREATE TABLE IF NOT EXISTS attempt_log (
        job INTEGER NOT NULL,

        n INTEGER NOT NULL
          CHECK(n BETWEEN 1 AND 3),

        model TEXT NOT NULL,

        started INTEGER NOT NULL,

        status TEXT NOT NULL
          DEFAULT 'running',

        details TEXT,

        PRIMARY KEY(job, n)
      ) STRICT;
    `);

    const begin = db.prepare(`
      INSERT INTO attempt_log(
        job, n, model, started
      )

      SELECT ?,?,?,?

      WHERE EXISTS (
        SELECT 1
        FROM issue_state
        WHERE id=?
        AND status='running'
      )

      AND (
        ?=1 OR EXISTS (
          SELECT 1
          FROM attempt_log
          WHERE job=?
          AND n=?
          AND status='failed'
        )
      )

      ON CONFLICT DO NOTHING
    `);

    const end = db.prepare(`
      UPDATE attempt_log
      SET status=?, details=?
      WHERE job=?
      AND n=?
      AND status='running'
    `);

    const read = db.prepare(`
      SELECT
        n AS number,
        model,
        started,
        status,
        details

      FROM attempt_log

      WHERE job=?

      ORDER BY n
    `);

    return {
      track(id, runner) {
        if (
          !Number.isSafeInteger(id) ||
          id < 1
        ) {
          throw Error('INVALID_ID');
        }

        let count = 0;

        return async job => {
          const n = ++count;

          const model = job.model;

          const start = Date.now();

          const saved = begin.run(
            id,
            n,
            model,
            start,
            id,
            n,
            id,
            n - 1
          );

          if (!saved.changes) {
            throw Error('ATTEMPT_BLOCKED');
          }

          function finish(status, data) {
            const [row] = summarize({
              attempts: [
                {
                  model,
                  status,
                  code: data?.code,
                  tokens: data?.tokens,
                  durationMs: Date.now() - start
                }
              ]
            });

            row.number = n;

            const updated = end.run(
              status,
              JSON.stringify(row),
              id,
              n
            );

            if (!updated.changes) {
              throw Error('ATTEMPT_NOT_SAVED');
            }
          }

          let result;

          try {
            result = await runner(job);
          } catch (error) {
            finish('failed', error);

            throw error;
          }

          finish('success', result);

          return result;
        };
      },

      list(id) {
        return read.all(id).map(
          ({ details, ...row }) =>
            details
              ? {
                  ...row,
                  ...JSON.parse(details)
                }
              : row
        );
      },

      close() {
        db.close();
      }
    };
  } catch (error) {
    db.close();

    throw error;
  }
}