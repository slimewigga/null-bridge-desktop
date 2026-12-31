import { DatabaseSync } from 'node:sqlite';
import { join, isAbsolute } from 'node:path';

export function acquireInstanceLock(dir) {
  if (!isAbsolute(dir)) {
    throw Error('ABSOLUTE_DIR_REQUIRED');
  }

  const db = new DatabaseSync(
    join(dir, 'instance-lock.sqlite')
  );

  try {
    db.exec('PRAGMA busy_timeout = 0');

    db.exec('BEGIN IMMEDIATE');

  } catch (error) {
    db.close();

    // SQLITE_BUSY
    if (error.errcode === 5) {
      return null;
    }

    throw error;
  }

  let held = true;

  return function release() {
    if (!held) return;

    db.close();

    held = false;
  };
}