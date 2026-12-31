
import fs from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {tmpdir} from 'node:os';
import assert from 'node:assert/strict';
import {snapshot,preview,select} from './project-registry-dev20.mjs';
import {runtimeProfile} from './runtime-profile.mjs';

const real=fs.realpathSync.native, join=path.join;
const hash=x=>createHash('sha256').update(x).digest('hex');
const check=(ok,msg)=>{if(!ok) throw Error(msg);};
const exists=p=>fs.lstatSync(p,{throwIfNoEntry:false});
const hex=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
const save=(p,v,mode=0o600)=>fs.writeFileSync(p,v,{flag:'wx',flush:true,mode});

function getPlan(root,id){
  const env={...process.env};
  for(const name of ['NULL_BRIDGE_GITHUB_TOKEN','GITHUB_TOKEN','GH_TOKEN','NODE_OPTIONS']) delete env[name];
  const script=join(path.dirname(fileURLToPath(import.meta.url)),'transport-dev20.mjs');
  env.NULL_BRIDGE_PROFILE_ROOT=real(root);
  const r=spawnSync(process.execPath,[script,'--result',id],
    {cwd:root,env,encoding:'utf8',timeout:110000,maxBuffer:65536,windowsHide:true});
  check(r.status===0,'RESULT_UNAVAILABLE');
  return JSON.parse(r.stdout);
}

function readArtifact(file,limit){
  const before=fs.lstatSync(file,{bigint:true});
  check(before.isFile()&&before.nlink===1n&&before.size<=BigInt(limit)&&real(file)===file,'UNSAFE_ARTIFACT');
  const fd=fs.openSync(file,fs.constants.O_RDONLY);
  try{
    function unchanged(st){
      return st.isFile()&&st.nlink===1n&&st.dev===before.dev&&st.ino===before.ino&&
        st.size===before.size&&st.ctimeNs===before.ctimeNs&&st.mtimeNs===before.mtimeNs;
    }
    check(unchanged(fs.fstatSync(fd,{bigint:true})),'ARTIFACT_CHANGED');
    const bytes=Buffer.alloc(Number(before.size));
    let offset=0;
    while(offset<bytes.length){
      const read=fs.readSync(fd,bytes,offset,bytes.length-offset,offset);
      check(read>0,'ARTIFACT_CHANGED');
      offset+=read;
    }
    check(unchanged(fs.fstatSync(fd,{bigint:true}))&&unchanged(fs.lstatSync(file,{bigint:true}))&&
      real(file)===file,'ARTIFACT_CHANGED');
    return bytes;
  }finally{fs.closeSync(fd);}
}

function restoration(root,id,heldLock){
  check(typeof id==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id),'INVALID_ID');
  root=real(root);
  const drafts=join(root,'.drafts-dev20');
  check(fs.lstatSync(drafts).isDirectory()&&real(drafts)===drafts,'UNSAFE_DIRECTORY');
  const receipt=JSON.parse(readArtifact(join(drafts,id+'.applied'),4096).toString('utf8'));
  check(receipt?.status==='applied'&&receipt.id===id&&receipt.backup===id+'.before'&&
    Number.isSafeInteger(receipt.issueId)&&receipt.issueId>0&&hex(receipt.approval)&&
    hex(receipt.before)&&hex(receipt.after)&&receipt.before!==receipt.after,'INVALID_APPLY_RECEIPT');
  check(!exists(join(drafts,id+'.restored')),'ALREADY_RESTORED');
  check(!exists(join(drafts,id+'.restore-from')),'REVIEW_REQUIRED');
  const {p,dir}=select(root,receipt.project);
  check(p.writable.includes(receipt.file),'WRITE_DENIED');
  const lock=join(dir,'.dev18.lock');
  check(heldLock===lock||!exists(lock),'REVIEW_REQUIRED');
  const backup=readArtifact(join(drafts,id+'.before'),16384);
  check(hash(backup)===receipt.before,'BACKUP_HASH_MISMATCH');
  const current=snapshot(root,receipt.project).files.find(item=>item.file===receipt.file);
  check(current?.sha256===receipt.after,'RESTORE_CONFLICT');
  return {receipt,backup,lock,drafts,target:join(dir,receipt.file)};
}

export function checkRestoration(root,id){
  const {receipt}=restoration(root,id);
  return {status:'restore_ready', id, project:receipt.project, file:receipt.file};
}

export function restore(root,id,expected){
  const first=restoration(root,id);
  const {receipt,lock,drafts,target}=first;
  check(expected?.project===receipt.project&&expected.file===receipt.file&&
    expected.approval===receipt.approval&&expected.issueId===receipt.issueId,'RESTORE_TASK_MISMATCH');
  const staging=join(path.dirname(target),`.dev20-restore-${randomUUID()}`);
  const displaced=staging+'.displaced', probe=staging+'.probe';
  const forward=join(drafts,id+'.restore-from');
  save(lock,JSON.stringify({id,operation:'restore',staging:path.basename(staging)}));
  let staged=false, probed=false, moved=false, published=false, archived=false;
  try{
    function recheck(){
      const current=restoration(root,id,lock);
      check(current.target===target&&JSON.stringify(current.receipt)===JSON.stringify(receipt),'RESTORE_CONFLICT');
      return current.backup;
    }
    save(staging,recheck(),fs.lstatSync(target).mode&0o777);
    staged=true;
    fs.linkSync(staging,probe);
    probed=true;
    fs.unlinkSync(probe);
    probed=false;
    recheck();
    fs.renameSync(target,displaced);
    moved=true;
    const previous=readArtifact(displaced,16384);
    check(hash(previous)===receipt.after,'RESTORE_CONFLICT');
    save(forward,previous);
    archived=true;
    // The target may have been recreated since the rename. Never overwrite it.
    fs.linkSync(staging,target);
    published=true;
    fs.unlinkSync(staging);
    staged=false;
    check(hash(readArtifact(target,16384))===receipt.before,'VERIFY_FAILED');
    const restored={status:'restored',id,project:receipt.project,file:receipt.file,sha256:receipt.before};
    save(join(drafts,id+'.restored'),JSON.stringify(restored));
    fs.unlinkSync(displaced);
    fs.unlinkSync(lock);
    return restored;
  }catch(error){
    if(moved&&!published){
      try{
        fs.linkSync(displaced,target);
        fs.unlinkSync(displaced);
        moved=false;
      }catch{throw Error('REVIEW_REQUIRED');}
    }
    if(!moved&&!published){
      if(probed) fs.unlinkSync(probe);
      if(staged) fs.unlinkSync(staging);
      if(archived) fs.unlinkSync(forward);
      fs.unlinkSync(lock);
    }
    if(published) throw Error('REVIEW_REQUIRED');
    throw error;
  }
}

function apply(root,id,approval,readPlan=getPlan){
  check(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id)&&hex(approval),'INVALID_APPROVAL');
  root=real(root);
  const initial=readPlan(root,id);
  const project=initial.project, file=initial.before.file;
  const {dir,p:policy}=select(root,project);
  check(policy.writable.includes(file),'WRITE_DENIED');
  const drafts=join(root,'.drafts-dev20');
  for(const p of [dir,drafts]){
    check(fs.lstatSync(p).isDirectory()&&real(p)===p,'UNSAFE_DIRECTORY');
  }
  const target=join(dir,file), lock=join(dir,'.dev18.lock');
  const backup=join(drafts,id+'.before'), done=join(drafts,id+'.applied');
  const tmp=join(path.dirname(target),'.dev20-'+id+'.tmp');
  check(!exists(done),'ALREADY_APPLIED');
  check(!exists(backup)&&!exists(tmp)&&!exists(lock),'REVIEW_REQUIRED');

  function scope(){
    const now=select(root,project);
    check(now.dir===dir&&JSON.stringify(now.p)===JSON.stringify(policy),'POLICY_CHANGED');
  }
  function validated(){
    scope();
    const p=readPlan(root,id);
    check(p.status==='awaiting_approval'&&p.project===project&&
      p.before?.file===file&&p.after?.file===file,'SELECTION_MISMATCH');
    check(p.approval===approval&&hex(p.before.sha256)&&hex(p.after.sha256)&&
      typeof p.before.text==='string'&&typeof p.after.text==='string'&&
      hash(p.before.text)===p.before.sha256&&hash(p.after.text)===p.after.sha256,'APPROVAL_MISMATCH');
    const fresh=preview(root,project,file,{
      project,file,sha256:p.before.sha256,text:p.after.text});
    check(fresh.approval===approval,'APPROVAL_MISMATCH');
    return p;
  }
  const first=validated();
  save(lock,JSON.stringify({id,approval}));
  const plan=validated();
  check(JSON.stringify(plan)===JSON.stringify(first),'RESULT_CHANGED');
  const before=snapshot(root,project);
  const st=fs.lstatSync(target);
  check(st.isFile()&&st.nlink===1&&real(target)===target,'UNSAFE_FILE');
  const data=Buffer.from(plan.before.text,'utf8');
  check(hash(data)===plan.before.sha256,'PREIMAGE_CONFLICT');
  save(backup,data);
  save(tmp,plan.after.text,st.mode&0o777);
  check(hash(fs.readFileSync(backup))===plan.before.sha256&&
    hash(fs.readFileSync(tmp))===plan.after.sha256,'STAGING_FAILED');
  const current=snapshot(root,project);
  check(JSON.stringify(current)===JSON.stringify(before)&&
    current.files.some(f=>f.file===file&&f.sha256===plan.before.sha256),'PREIMAGE_CONFLICT');
  check(real(dir)===dir&&real(target)===target&&fs.lstatSync(target).nlink===1,'UNSAFE_FILE');
  scope();
  check(hash(fs.readFileSync(target))===plan.before.sha256,'PREIMAGE_CONFLICT');
  fs.renameSync(tmp,target);
  const expected=before.files.map(f=>f.file===file?plan.after:f);
  check(JSON.stringify(snapshot(root,project).files)===JSON.stringify(expected),'VERIFY_FAILED');
  const receipt={status:'applied',id,issueId:plan.issueId,project,
    file,approval,before:plan.before.sha256,after:plan.after.sha256,backup:path.basename(backup)};
  save(done,JSON.stringify(receipt));
  fs.unlinkSync(lock);
  return receipt;
}

function test(){
  const project="demo", file="calculator.mjs";
  const root=fs.mkdtempSync(join(tmpdir(),'dev18-'));
  try{
    const id='00000000-0000-4000-8000-000000000001', dir=join(root,'workspace-v030');
    fs.mkdirSync(dir);fs.mkdirSync(join(root,'.drafts-dev20'));
    const target=join(dir,'calculator.mjs');
    fs.writeFileSync(target,'old');fs.writeFileSync(join(dir,'calculator.test.mjs'),'test');
    fs.writeFileSync(join(root,'projects-dev15.json'),JSON.stringify({projects:{demo:{
      enabled:true,path:'workspace-v030',readable:['calculator.mjs','calculator.test.mjs'],writable:['calculator.mjs']}}}));
    const p={status:'awaiting_approval',issueId:1,...preview(root,project,file,{
      project,file,sha256:hash('old'),text:'new'})};
    const get=()=>p;
    assert.throws(()=>apply(root,id,'0'.repeat(64),get),/APPROVAL_MISMATCH/);
    fs.writeFileSync(target,'changed');
    assert.throws(()=>apply(root,id,p.approval,get),/PREIMAGE_CONFLICT/);
    fs.writeFileSync(target,'old');
    const applied=apply(root,id,p.approval,get);
    assert.equal(applied.status,'applied');
    assert.equal(fs.readFileSync(target,'utf8'),'new');
    assert.equal(fs.readFileSync(join(root,'.drafts-dev20',id+'.before'),'utf8'),'old');
    assert.equal(fs.readFileSync(join(dir,'calculator.test.mjs'),'utf8'),'test');
    assert.throws(()=>apply(root,id,p.approval,get),/ALREADY_APPLIED/);
    assert.deepEqual(checkRestoration(root,id),{status:'restore_ready',id,project,file});
    assert.equal(fs.readFileSync(target,'utf8'),'new');
    fs.writeFileSync(target,'later user edit');
    assert.throws(()=>checkRestoration(root,id),/RESTORE_CONFLICT/);
    assert.throws(()=>restore(root,id,applied),/RESTORE_CONFLICT/);
    assert.equal(fs.readFileSync(target,'utf8'),'later user edit');
    fs.writeFileSync(target,'new');
    fs.writeFileSync(join(root,'.drafts-dev20',id+'.before'),'damaged');
    assert.throws(()=>checkRestoration(root,id),/BACKUP_HASH_MISMATCH/);
    fs.writeFileSync(join(root,'.drafts-dev20',id+'.before'),'old');
    assert.equal(restore(root,id,applied).status,'restored');
    assert.equal(fs.readFileSync(target,'utf8'),'old');
    assert.equal(fs.readFileSync(join(root,'.drafts-dev20',id+'.restore-from'),'utf8'),'new');
    assert.throws(()=>restore(root,id,applied),/ALREADY_RESTORED/);
  }finally{fs.rmSync(root,{recursive:true,force:true,maxRetries:3});}
  console.log('DEV20_APPLY_TEST_OK');
}

if(process.argv[1]&&pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url){
  const [mode,...a]=process.argv.slice(2);
  try{
    if(mode==='--test'&&!a.length) test();
    else if(mode==='--apply'&&a.length===2) console.log(JSON.stringify(apply(runtimeProfile(import.meta.url),...a),null,2));
    else if(mode==='--check-restore'&&a.length===1) console.log(JSON.stringify(checkRestoration(runtimeProfile(import.meta.url),...a)));
    else throw Error('INVALID_ARGUMENTS');
  }catch(e){
    console.error(/^[A-Z_]+$/.test(e.message)?e.message:(e.code||'DEV18_FAILED'));
    process.exitCode=1;
  }
}

