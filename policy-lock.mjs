
import fs from 'node:fs';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';

export function acquirePolicyLock(root) {
  if(!path.isAbsolute(root) ||
    fs.realpathSync.native(root)!==root) {
    throw Error('UNSAFE_LOCK_ROOT');
  }

  const legacy=path.join(
    root,'projects-dev15.json.dev21.lock'
  );

  if(fs.lstatSync(legacy,{
    throwIfNoEntry:false
  })) {
    throw Error('POLICY_BUSY');
  }

  const file=path.join(
    root,'policy-lock.sqlite'
  );

  const st=fs.lstatSync(file,{
    throwIfNoEntry:false
  });

  if(st && (!st.isFile() ||
    st.nlink!==1 ||
    fs.realpathSync.native(file)!==file)) {
    throw Error('UNSAFE_POLICY_LOCK');
  }

  const db=new DatabaseSync(file);

  try {
    db.exec('PRAGMA busy_timeout=0');
    db.exec('BEGIN IMMEDIATE');

    if(fs.lstatSync(legacy,{
      throwIfNoEntry:false
    })) {
      throw Error('POLICY_BUSY');
    }
  } catch(e) {
    db.close();

    if(e.errcode===5 ||
       e.errcode===6) {
      throw Error('POLICY_BUSY');
    }

    throw e;
  }

  let held=true;

  return ()=>{
    if(!held) return;
    db.close();
    held=false;
  };
}
