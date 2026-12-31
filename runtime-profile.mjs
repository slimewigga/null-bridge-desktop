import { closeSync, constants, fstatSync, lstatSync, openSync, realpathSync, writeSync } from 'node:fs';
import { dirname, isAbsolute, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

export function runtimeProfile(moduleUrl) {
  const location = process.env.NULL_BRIDGE_PROFILE_ROOT;
  if (location === undefined) return dirname(fileURLToPath(moduleUrl));
  if (!isAbsolute(location) || normalize(location) !== location) {
    throw Error('INVALID_PROFILE_ROOT');
  }
  const stat = lstatSync(location, {throwIfNoEntry:false});
  if (!stat?.isDirectory() || stat.isSymbolicLink() ||
      realpathSync.native(location) !== location) {
    throw Error('INVALID_PROFILE_ROOT');
  }
  return location;
}

export function unsafeFile(operation, role, predicate) {
  try {
    const local=process.env.LOCALAPPDATA;
    if (typeof local==='string' && isAbsolute(local)) {
      const dir=join(realpathSync.native(local),'NULL-Bridge');
      if (realpathSync.native(dir)===dir) {
        const name=join(dir,'file-safety.jsonl');
        const listed=lstatSync(name,{throwIfNoEntry:false});
        if (!listed || (listed.isFile() && listed.nlink===1 && realpathSync.native(name)===name)) {
          const fd=openSync(name,constants.O_WRONLY|constants.O_APPEND|constants.O_CREAT|(constants.O_NOFOLLOW||0),0o600);
          try {
            const opened=fstatSync(fd);
            const current=lstatSync(name);
            if (opened.isFile() && opened.nlink===1 && opened.size<65536 &&
                current.isFile() && current.dev===opened.dev && current.ino===opened.ino &&
                realpathSync.native(name)===name) writeSync(fd,JSON.stringify({operation,role,predicate})+'\n');
          } finally { closeSync(fd); }
        }
      }
    }
  } catch { /* Diagnostics cannot change the safety decision. */ }
  throw Error('UNSAFE_FILE');
}

export function assertSafeFile(file, stat, operation, role) {
  if (!stat.isFile()) unsafeFile(operation,role,'file_type');
  if (stat.nlink!==1 && stat.nlink!==1n) unsafeFile(operation,role,'link_count');
  if (realpathSync.native(file)!==file) unsafeFile(operation,role,'canonical_path');
}
