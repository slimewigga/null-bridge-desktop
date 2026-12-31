import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { acquirePolicyLock } from '../policy-lock.mjs';
import { list, validateRegistry, validateProjectText, validateSnapshotSize } from '../project-registry-dev20.mjs';

const blankPage = '<!doctype html>\n<html lang="en">\n<head><meta charset="utf-8"><title>New project</title></head>\n<body>\n</body>\n</html>\n';

export function readImportFile(file, requireHtml=true) {
  if (typeof file !== 'string' || !path.isAbsolute(file) || (requireHtml && path.extname(file).toLowerCase() !== '.html'))
    throw Error('INVALID_IMPORT');
  const before = fs.lstatSync(file, {bigint:true});
  if (before.size > 16384n) throw Error('FILE_LIMIT');
  if (!before.isFile() || before.nlink !== 1n ||
      fs.realpathSync.native(file) !== path.resolve(file)) throw Error('INVALID_IMPORT');
  const fd=fs.openSync(file,fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    const current=fs.fstatSync(fd,{bigint:true});
    if (!current.isFile() || current.nlink!==1n || current.dev!==before.dev ||
        current.ino!==before.ino || current.size!==before.size ||
        current.mtimeNs!==before.mtimeNs || current.ctimeNs!==before.ctimeNs) throw Error('IMPORT_CHANGED');
    const bytes=Buffer.alloc(Number(before.size));
    for(let offset=0;offset<bytes.length;) {
      const count=fs.readSync(fd,bytes,offset,bytes.length-offset,offset);
      if (!count) throw Error('IMPORT_CHANGED');
      offset+=count;
    }
    const after=fs.fstatSync(fd,{bigint:true});
    const entry=fs.lstatSync(file,{bigint:true});
    for (const stat of [after,entry]) {
      if (!stat.isFile() || stat.nlink!==1n || stat.dev!==before.dev ||
          stat.ino!==before.ino || stat.size!==before.size ||
          stat.mtimeNs!==before.mtimeNs || stat.ctimeNs!==before.ctimeNs) throw Error('IMPORT_CHANGED');
    }
    if (fs.realpathSync.native(file)!==path.resolve(file)) throw Error('IMPORT_CHANGED');
    return validateProjectText(new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes));
  } finally { fs.closeSync(fd); }
}

export function readImportSelection(paths) {
  if (!Array.isArray(paths) || !paths.length) throw Error('INVALID_IMPORT');
  if (paths.length>32) throw Error('IMPORT_LIMIT');
  const folder=path.dirname(paths[0]);
  const files=Object.create(null);
  let total=0;
  for (const file of paths) {
    const name=path.basename(file);
    if (path.dirname(file)!==folder || Object.hasOwn(files,name)) throw Error('INVALID_IMPORT');
    files[name]=readImportFile(file,false);
    total+=Buffer.byteLength(files[name],'utf8');
    if (total>32768) throw Error('IMPORT_LIMIT');
  }
  return files;
}

export function readImportFolder(folder) {
  if (typeof folder !== 'string' || !path.isAbsolute(folder) ||
      fs.realpathSync.native(folder)!==path.resolve(folder)) throw Error('INVALID_IMPORT');
  const files=Object.create(null);
  let total=0;
  let directories=0;
  function visit(dir, relative='', depth=0) {
    if (++directories>64 || depth>16) throw Error('IMPORT_LIMIT');
    const stat=fs.lstatSync(dir);
    if (!stat.isDirectory() || stat.isSymbolicLink() || fs.realpathSync.native(dir)!==dir)
      throw Error('INVALID_IMPORT');
    for (const entry of fs.readdirSync(dir,{withFileTypes:true})) {
      const name=relative ? `${relative}/${entry.name}` : entry.name;
      const file=path.join(dir,entry.name);
      if (entry.isDirectory()) { visit(file,name,depth+1); continue; }
      if (!entry.isFile()) throw Error('INVALID_IMPORT');
      if (Object.keys(files).length>=32) throw Error('IMPORT_LIMIT');
      const text=readImportFile(file,false);
      total+=Buffer.byteLength(text,'utf8');
      if (total>32768) throw Error('IMPORT_LIMIT');
      files[name]=text;
    }
  }
  visit(folder);
  if (!Object.keys(files).length) throw Error('INVALID_IMPORT');
  return files;
}

export function importErrorStatus(error) {
  if (['FILE_LIMIT','TOTAL_LIMIT','SNAPSHOT_LIMIT','IMPORT_LIMIT'].includes(error?.message)) return 'size';
  if (['INVALID_TEXT','SENSITIVE_TEXT'].includes(error?.message) ||
      error?.code === 'ERR_ENCODING_INVALID_ENCODED_DATA') return 'content';
  if (error?.message === 'IMPORT_CHANGED') return 'changed';
  return 'unavailable';
}

export function createProject(root, id, contents=blankPage) {
  if (typeof id !== 'string' || !/^[a-z0-9_-]{1,48}$/.test(id) ||
      id === 'prototype' || Object.hasOwn(Object.prototype, id)) {
    return 'invalid';
  }
  const files=typeof contents==='string'?{'index.html':contents}:contents;
  if (!files || typeof files!=='object' || Array.isArray(files)) throw Error('INVALID_IMPORT');
  const names=Object.keys(files);
  if (!names.length || names.length>32) throw Error('INVALID_IMPORT');
  let total=0;
  for (const text of Object.values(files)) {
    validateProjectText(text);
    total+=Buffer.byteLength(text,'utf8');
  }
  if (total>32768) throw Error('INVALID_IMPORT');
  validateSnapshotSize({project:id,files:names.map(name=>({
    file:name,sha256:createHash('sha256').update(files[name]).digest('hex'),text:files[name]
  }))});
  const base = fs.realpathSync.native(root);
  const release = acquirePolicyLock(base);
  try {
    const registered = list(base);
    if (registered.some(project => project.id.toLowerCase() === id)) return 'exists';
    if (registered.length >= 32) return 'limit';

    const registryFile = path.join(base, 'projects-dev15.json');
    const originalRegistry = fs.readFileSync(registryFile);
    const registry = JSON.parse(originalRegistry.toString('utf8'));
    registry.projects[id] = {enabled:true,path:`projects/${id}`,readable:names,writable:names};
    try { validateRegistry(registry); } catch { return 'invalid'; }
    const projectsDir = path.join(base, 'projects');
    fs.mkdirSync(projectsDir, { recursive:true });
    const stat = fs.lstatSync(projectsDir);
    if (!stat.isDirectory() || stat.isSymbolicLink() || fs.realpathSync.native(projectsDir) !== projectsDir)
      throw Error('UNSAFE_PROJECT_DIRECTORY');

    const directory = path.join(projectsDir, id);
    try { fs.mkdirSync(directory); }
    catch (error) { if (error.code === 'EEXIST') return 'exists'; throw error; }
    const temporary = path.join(base, `projects-dev15.${randomUUID()}.tmp`);
    let committed = false;
    try {
      for (const name of names) {
        const destination=path.join(directory,...name.split('/'));
        fs.mkdirSync(path.dirname(destination),{recursive:true});
        fs.writeFileSync(destination,files[name],{flag:'wx'});
      }
      fs.writeFileSync(temporary, JSON.stringify(registry, null, 2)+'\n', { flag:'wx', flush:true });
      const backup = `${registryFile}.${randomUUID()}.bak`;
      fs.copyFileSync(registryFile, backup, fs.constants.COPYFILE_EXCL);
      const hash = bytes => createHash('sha256').update(bytes).digest('hex');
      const expected = hash(originalRegistry);
      if (hash(fs.readFileSync(backup)) !== expected || hash(fs.readFileSync(registryFile)) !== expected)
        throw Error('REGISTRY_BACKUP_MISMATCH');
      fs.renameSync(temporary, registryFile);
      committed = true;
      return 'created';
    } finally {
      if (!committed) {
        try { fs.unlinkSync(temporary); } catch (error) { if (error.code !== 'ENOENT') throw error; }
        fs.rmSync(directory,{recursive:true,force:true});
      }
    }
  } finally { release(); }
}
