import {acquirePolicyLock} from './policy-lock.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  list, select, snapshot
} from './project-registry-dev20.mjs';

const NAME = 'remote-access-dev235.json';

function check(ok, code) {
  if (!ok) throw Error(code);
}

function validId(id) {
  return typeof id === 'string' &&
    /^[a-z0-9_-]{1,48}$/.test(id) &&
    id !== 'prototype' &&
    !Object.hasOwn(Object.prototype, id);
}

function hash(value) {
  return createHash('sha256')
    .update(JSON.stringify(value))
    .digest('hex');
}

function readPolicy(root) {
  const file = path.join(root, NAME);
  const st = fs.lstatSync(file, {
    throwIfNoEntry: false
  });

  if (!st) return { version: 236, grants: {} };

  check(st.isFile() &&
    st.nlink === 1 &&
    st.size <= 32768 &&
    fs.realpathSync.native(file) === file,
    'UNSAFE_REMOTE_POLICY');

  const raw = fs.readFileSync(file, 'utf8');
  const data = JSON.parse(raw);

  check(data && [235,236].includes(data.version) &&
    Object.keys(data).length === 2 &&
    data.grants &&
    typeof data.grants === 'object' &&
    !Array.isArray(data.grants),
    'INVALID_REMOTE_POLICY');

  const ids = Object.keys(data.grants);

  check(ids.length <= 32, 'GRANT_LIMIT');

  check(
    raw.replace(/"(?:\\.|[^"\\])*"/g, '')
      .split(':').length - 1 === 2 + ids.length,
    'DUPLICATE_KEY'
  );

  for (const id of ids) {
    check(validId(id) &&
      typeof data.grants[id] === 'string' &&
      (
      data.version===235
        ? /^[a-f0-9]{64}$/.test(data.grants[id])
        : /^[a-f0-9]{64}:[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(data.grants[id])
    ),
      'INVALID_GRANT');
  }

  if(data.version===235){
    return {version:236,grants:{}};
  }
  return data;
}

function fingerprint(root, id) {
  check(validId(id), 'INVALID_ID');
  check(id !== 'demo', 'DEMO_REMOTE_DENIED');

  const { p, dir } = select(root, id);

  check(p.path.startsWith('projects/'),
    'REMOTE_DIRECTORY_DENIED');

  const registryFile = path.join(
    root, 'projects-dev15.json'
  );

  const st = fs.lstatSync(registryFile, {
    bigint: true
  });

  check(st.isFile() &&
    st.nlink === 1n &&
    fs.realpathSync.native(registryFile) ===
      registryFile,
    'UNSAFE_REGISTRY');

  const registryVersion = [
    st.dev.toString(),
    st.ino.toString(),
    st.size.toString(),
    st.mtimeNs.toString(),
    st.ctimeNs.toString(),
    hash(fs.readFileSync(
      registryFile
    ).toString('base64'))
  ];

  return hash([
    'DEV2353',
    registryVersion,
    id,
    dir,
    p.path,
    p.enabled,
    p.readable,
    p.writable
  ]);
}

export function grantGeneration(root, id, file) {
  check(validId(id), 'INVALID_ID');

  const data = readPolicy(root);

  check(Object.hasOwn(data.grants, id),
    'REMOTE_ACCESS_DENIED');

  check(data.grants[id].split(':')[0] === fingerprint(root, id),
    'REMOTE_POLICY_CHANGED');

  const { p } = select(root, id);

  check(p.writable.includes(file),
    'WRITE_DENIED');

  snapshot(root, id);

  return data.grants[id];
}

export function authorize(root,id,file){
  grantGeneration(root,id,file);
  return true;
}

export function remoteProjects(root) {
  const data = readPolicy(root);
  const registered = list(root);

  return registered
    .filter(p => Object.hasOwn(data.grants, p.id))
    .map(p => {
      let active = false;
      let writable = [];

      try {
        active = p.enabled &&
          data.grants[p.id].split(':')[0] ===
            fingerprint(root, p.id);

        if (active) {
          writable = select(root, p.id).p.writable;
        }
      } catch {
        active = false;
      }

      return {
        id: p.id,
        enabled: active,
        writable
      };
    });
}

export function reviewRemoteAccess(root, id) {
  const release = acquirePolicyLock(root);
  try {
    const {p} = select(root,id);
    return {version:fingerprint(root,id),readable:p.readable,writable:p.writable};
  } finally { release(); }
}

export function updateRemoteAccess(root, mode, id, reviewedVersion) {
  check(validId(id), 'INVALID_ID');

  const file = path.join(root, NAME);
  const lock = path.join(
    root, 'projects-dev15.json.dev21.lock'
  );

  const tmp = file + '.' + randomUUID() + '.tmp';
  const release = acquirePolicyLock(root);

  try {
    check(!fs.existsSync(path.join(
      root, '.drafts-dev20', 'dev20-active.json'
    )), 'LOCAL_JOB_ACTIVE');

    const data = readPolicy(root);

    if (mode === '--grant') {
      const digest = fingerprint(root, id);

      if (reviewedVersion !== undefined) check(digest === reviewedVersion, 'PROJECT_CHANGED');
      snapshot(root, id);

      check(select(root, id).p.writable.length > 0,
        'NO_WRITABLE_FILES');

      data.grants[id] = digest + ':' + randomUUID();

    } else if (mode === '--revoke') {
      check(Object.hasOwn(data.grants, id),
        'REMOTE_ACCESS_DENIED');

      delete data.grants[id];

    } else {
      throw Error('INVALID_ARGUMENTS');
    }

    check(Object.keys(data.grants).length <= 32,
      'GRANT_LIMIT');

    if (fs.existsSync(file)) {
      const backup = file + '.' + randomUUID() + '.bak';
      const digest = name => createHash('sha256').update(fs.readFileSync(name)).digest('hex');
      const original = digest(file);
      fs.copyFileSync(file, backup, fs.constants.COPYFILE_EXCL);
      check(digest(backup) === original && digest(file) === original, 'POLICY_BACKUP_MISMATCH');
    }

    fs.writeFileSync(
      tmp,
      JSON.stringify(data, null, 2),
      { flag: 'wx', flush: true, mode: 0o600 }
    );

    fs.renameSync(tmp, file);

    return {
      status: mode === '--grant'
        ? 'REMOTE_ACCESS_GRANTED'
        : 'REMOTE_ACCESS_REVOKED',
      project: id
    };

  } finally {
    try {
      if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
    } finally {
      release();
    }
  }
}

if (process.argv[1] &&
  pathToFileURL(path.resolve(process.argv[1])).href
    === import.meta.url) {

  const root = fs.realpathSync.native(
    path.dirname(fileURLToPath(import.meta.url))
  );

  try {
    const args = process.argv.slice(2);
    const [mode, id, file] = args;

    if (mode === '--list' && args.length === 1) {
      console.log(JSON.stringify(
        remoteProjects(root), null, 2
      ));

    } else if (
      ['--grant', '--revoke'].includes(mode) &&
      args.length === 2
    ) {
      console.log(JSON.stringify(updateRemoteAccess(root, mode, id)));

    } else if (
      mode === '--check' && args.length === 3
    ) {
      authorize(root, id, file);
      console.log('REMOTE_ACCESS_OK');

    } else {
      throw Error('INVALID_ARGUMENTS');
    }

  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  }
}