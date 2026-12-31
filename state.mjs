import { DatabaseSync } from 'node:sqlite';

function issueId(id) {
  if (!Number.isSafeInteger(id) || id < 1) {
    throw Error('INVALID_ISSUE_ID');
  }

  return id;
}

export function openState(file) {
  const db = new DatabaseSync(file);

  try {
    db.exec(`
      PRAGMA busy_timeout = 5000;
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = FULL;

      CREATE TABLE IF NOT EXISTS issue_state (
        id INTEGER PRIMARY KEY
          CHECK(id BETWEEN 1 AND 9007199254740991),

        status TEXT NOT NULL
          CHECK(status IN (
            'running',
            'ready',
            'published'
          )),

        result TEXT,

        CHECK(
          (status = 'running' AND result IS NULL)
          OR
          (
            status IN ('ready', 'published')
            AND result IS NOT NULL
            AND json_type(result) = 'object'
          )
        )
      ) STRICT;
    `);

    const insert = db.prepare(`
      INSERT INTO issue_state (id, status)
      VALUES (?, 'running')
      ON CONFLICT(id) DO NOTHING
    `);

    const read = db.prepare(`
      SELECT status, result
      FROM issue_state
      WHERE id = ?
    `);

    const save = db.prepare(`
      UPDATE issue_state
      SET status = 'ready', result = ?
      WHERE id = ? AND status = 'running'
    `);

    const publish = db.prepare(`
      UPDATE issue_state
      SET status = 'published'
      WHERE id = ? AND status = 'ready'
    `);

    return {
      claim(id) {
        return insert.run(issueId(id)).changes === 1;
      },

      get(id) {
        const row = read.get(issueId(id));

        return row && { ...row };
      },

      save(id, result) {
        const key = issueId(id);
        const json = JSON.stringify(result);

        if (!json?.startsWith('{')) {
          throw Error('INVALID_RESULT');
        }

        if (save.run(json, key).changes !== 1) {
          throw Error('ISSUE_NOT_RUNNING');
        }
      },

      published(id) {
        if (publish.run(issueId(id)).changes !== 1) {
          throw Error('ISSUE_NOT_READY');
        }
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