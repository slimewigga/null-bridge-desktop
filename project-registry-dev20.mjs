import {assertSafeFile,unsafeFile} from './runtime-profile.mjs';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {fileURLToPath,pathToFileURL} from 'node:url';

const sha = data => createHash('sha256').update(data).digest('hex');
const check = (ok,code) => { if(!ok) throw Error(code); };
const object = v => v!==null && typeof v==='object' && !Array.isArray(v);
const exact = (v,...keys) => object(v) && Object.keys(v).length===keys.length &&
  keys.every(k=>Object.hasOwn(v,k));
const unique = names => new Set(names.map(s=>s.toLowerCase())).size===names.length;
const device = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i;
const secret = /secret|password|passwd|credential|token|private|api[-_]?key|keychain|keystore|cookie|oauth|id[-_](rsa|dsa|ecdsa|ed25519)|(?:^|[-_.])(env|auth|keys?|pem|pfx|p12|crt|cert|ssh|npmrc|netrc|kubeconfig|htpasswd|session)(?:[-_.]|$)/i;
function safe(name){
  check(typeof name==='string' && name.length<=240 && name.split('/').every(part=>
    /^[a-z0-9_-]+(?:\.[a-z0-9_-]+)*$/i.test(part) &&
    !device.test(part) && !secret.test(part)),'UNSAFE_NAME');
}
function clean(text){
  check(typeof text==='string' && text.isWellFormed() &&
    !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/.test(text),'INVALID_TEXT');
  check(!/-----BEGIN [^-]*PRIVATE KEY-----|(?:gh[pousr]_|github_pat_|sk-)[\w-]{16,}|AKIA[A-Z0-9]{16}|(?:api[_-]?key|password|secret|token)["']?\s*[:=]\s*["']?[^\s"']{6,}/i.test(text),'SENSITIVE_TEXT');
  return text;
}
export function validateProjectText(text) {
  check(typeof text==='string' && Buffer.byteLength(text,'utf8')<=16384,'FILE_LIMIT');
  return clean(text);
}
export function validateSnapshotSize(snapshot) {
  check(Buffer.byteLength(JSON.stringify(snapshot))<=49152,'SNAPSHOT_LIMIT');
  return snapshot;
}
function directory(base,relative){
  for(const part of relative.split('/')){
    base=path.join(base,part);
    const st=fs.lstatSync(base);
    check(st.isDirectory() && !st.isSymbolicLink() &&
      fs.realpathSync.native(base)===base,'UNSAFE_DIRECTORY');
  }
  return base;
}
function read(base,name,max,role){
  const parts=name.split('/'), leaf=parts.pop();
  const file=path.join(parts.length ? directory(base,parts.join('/')) : base,leaf);
  const old=fs.lstatSync(file,{bigint:true});
  assertSafeFile(file,old,'project_registry',role);
  check(old.size<=max,'FILE_LIMIT');
  const fd=fs.openSync(file,fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW||0));
  try{
    function verify(st){
      check(st.isFile() && st.nlink===1n && st.dev===old.dev && st.ino===old.ino &&
        st.size===old.size && st.ctimeNs===old.ctimeNs && st.mtimeNs===old.mtimeNs,'FILE_CHANGED');
    }
    verify(fs.fstatSync(fd,{bigint:true}));
    const data=Buffer.alloc(Number(old.size));
    for(let n=0;n<data.length;){
      const size=fs.readSync(fd,data,n,data.length-n,n);
      check(size>0,'FILE_CHANGED');
      n+=size;
    }
    verify(fs.fstatSync(fd,{bigint:true}));
    verify(fs.lstatSync(file,{bigint:true}));
    if(fs.realpathSync.native(file)!==file) unsafeFile('project_registry',role,'canonical_path');
    const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(data);
    return {file:name,sha256:sha(data),text};
  }finally{fs.closeSync(fd);}
}
function json(base,name){
  const text=read(base,name,65536,'registry_json').text.replace(/^\uFEFF/,'');
  let fields=0, value;
  try{
    value=JSON.parse(text,(_,v)=>{
      if(object(v)) fields+=Object.keys(v).length;
      return v;
    });
  }catch{throw Error('INVALID_JSON');}
  const keys=text.replace(/"(?:\\.|[^"\\])*"/g,'').split(':').length-1;
  check(keys===fields,'DUPLICATE_KEY');
  return value;
}
export function validateRegistry(c){
  check(exact(c,'projects') && object(c.projects),'INVALID_REGISTRY');
  const ids=Object.keys(c.projects);
  check(ids.length<=32 && unique(ids),'INVALID_REGISTRY');
  const dirs=[];
  for(const id of ids){
    const p=c.projects[id];
    check(/^[a-z0-9_-]{1,48}$/i.test(id) && id!=='prototype' &&
      !Object.hasOwn(Object.prototype,id),'INVALID_ID');
    check(exact(p,'enabled','path','readable','writable') && typeof p.enabled==='boolean' &&
      Array.isArray(p.readable) && p.readable.length>0 && p.readable.length<=32 &&
      Array.isArray(p.writable) && p.writable.length<=32,'INVALID_POLICY');
    safe(p.path);
    check((id==='demo' && p.path==='workspace-v030') ||
      p.path.startsWith('projects/'),'INVALID_DIRECTORY');
    const dir=p.path.toLowerCase()+'/';
    check(!dirs.some(d=>d.startsWith(dir) || dir.startsWith(d)),'OVERLAPPING_PROJECTS');
    dirs.push(dir);
    p.readable.forEach(safe);
    check(p.writable.every(f=>p.readable.includes(f)) &&
      unique(p.readable) && unique(p.writable),'INVALID_POLICY');
  }
  return c.projects;
}
function registry(root){
  check(typeof root==='string' && path.isAbsolute(root),'INVALID_ROOT');
  const base=fs.realpathSync.native(root);
  const c=json(base,'projects-dev15.json');
  return {base,projects:validateRegistry(c)};
}
export function list(root){
  return Object.entries(registry(root).projects).map(([id,p])=>({id,enabled:p.enabled}));
}
export function select(root,id){
  const {base,projects}=registry(root);
  check(typeof id==='string' && Object.hasOwn(projects,id),'UNKNOWN_PROJECT');
  const p=projects[id];
  check(p.enabled,'DISABLED_PROJECT');
  return {p,dir:directory(base,p.path)};
}
function source(dir,name){
  const item=read(dir,name,16384,'source_file');
  clean(item.text);
  return item;
}
export function snapshot(root,id){
  const {p,dir}=select(root,id);
  let total=0;
  const files=p.readable.map(name=>{
    const item=source(dir,name);
    total+=Buffer.byteLength(item.text);
    check(total<=32768,'TOTAL_LIMIT');
    return item;
  });
  const result={project:id,files};
  return validateSnapshotSize(result);
}
export function context(root,id,instructions){
  check(typeof instructions==='string' && instructions.length<=2000,'PROMPT_LIMIT');
  const prompt=clean(instructions)+'\n'+JSON.stringify(snapshot(root,id));
  check(prompt.length<=2000,'PROMPT_LIMIT');
  return prompt;
}
export function preview(root,id,file,proposal){
  check(exact(proposal,'project','file','sha256','text'),'INVALID_PROPOSAL');
  const {project,file:target,sha256,text}=proposal;
  check(project===id && target===file,'SELECTION_MISMATCH');
  const {p,dir}=select(root,id);
  check(p.writable.includes(file),'WRITE_DENIED');
  check(typeof sha256==='string' && /^[a-f0-9]{64}$/.test(sha256) &&
    typeof text==='string' && Buffer.byteLength(text)<=4096,'INVALID_PROPOSAL');
  clean(text);
  const before=source(dir,file);
  check(before.sha256===sha256,'PREIMAGE_CONFLICT');
  const approval=sha(JSON.stringify(['DEV15',id,dir,p.path,p.enabled,p.readable,p.writable,file,sha256,text]));
  return {project:id,approval,before,after:{file,sha256:sha(text),text}};
}
if(process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url){
  const root=path.dirname(fileURLToPath(import.meta.url));
  const args=process.argv.slice(2), [mode,id,file]=args;
  try{
    let result;
    if(mode==='--list' && args.length===1) result=list(root);
    else if(mode==='--read' && args.length===2) result=snapshot(root,id);
    else if(mode==='--preview' && args.length===3)
      result=preview(root,id,file,json(fs.realpathSync.native(root),'proposal-dev15.json'));
    else throw Error('INVALID_ARGUMENTS');
    console.log(JSON.stringify(result,null,2));
  }catch(e){
    console.error(/^[A-Z_]+$/.test(e.message)?e.message:(e.code||'READ_FAILED'));
    process.exitCode=1;
  }
}

