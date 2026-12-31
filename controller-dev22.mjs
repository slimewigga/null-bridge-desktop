import {acquirePolicyLock} from './policy-lock.mjs';
import {runtimeProfile,assertSafeFile} from './runtime-profile.mjs';
import {listenForRuntimeStop} from './runtime-stop.mjs';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {spawnSync} from 'node:child_process';
import {DatabaseSync} from 'node:sqlite';
import {allowed,check,hex,hash,positive,uuid,parseIssue,normalizePlan,publicError} from './protocol-dev22.mjs';
import {openState} from './state-dev22.mjs';
import {
  authorize, remoteProjects, grantGeneration
} from './remote-access-dev235.mjs';

const TOKEN='NULL_BRIDGE_GITHUB_TOKEN';
const json=JSON.stringify;
const planHash=p=>hash(json(p));
const exists=p=>fs.lstatSync(p,{throwIfNoEntry:false});

export async function executeCommand(c,state,ops) {
  if(typeof ops.withPolicyLock==='function') {
    return ops.withPolicyLock(
      ()=>executeLockedCommand(c,state,ops)
    );
  }

  return executeLockedCommand(c,state,ops);
}

export async function approveDisplayedPreview(id, version, state, ops) {
  return decideDisplayedPreview('APPROVE',id,version,state,ops);
}

async function decideDisplayedPreview(command, id, version, state, ops) {
  check(command==='APPROVE'||command==='REJECT','INVALID_REVIEW_COMMAND');
  check(uuid(id)&&hex(version),'INVALID_PREVIEW_VERSION');
  check(typeof ops.withPolicyLock==='function','POLICY_LOCK_REQUIRED');
  return ops.withPolicyLock(()=>{
    const task=state.task(id);
    check(task?.stage==='previewed'&&task.planHash===version,'PREVIEW_CHANGED');
    return executeLockedCommand({command,id,approval:task.approval},state,ops);
  });
}

export function withdrawSubmittedTask(id,digest,state,ops) {
  return ops.withPolicyLock(()=>{
    const task=state.task(id);
    check(task?.stage==='submitted' && task.digest===digest,'PREVIEW_CHANGED');
    return executeLockedCommand({command:'REJECT',id},state,ops);
  });
}

async function restoreDisplayedTask(id,version,state,ops) {
  return ops.withPolicyLock(async()=>{
    const task=state.task(id);
    check(task?.stage==='applied'&&task.planHash===version,'RESTORE_VERSION_CHANGED');
    check(!state.active(),'ACTIVE_TASK_EXISTS');
    await ops.preflight(task.project,task.file,false);
    check(task.generation&&task.generation===await ops.generation(task.project,task.file),
      'GRANT_GENERATION_CHANGED');
    await ops.checkRestore(task.id);
    state.changeTask(id,'applied','restoring');
    try {
      const restored=await ops.restore(task);
      check(restored?.status==='restored'&&restored.id===id&&restored.project===task.project&&
        restored.file===task.file&&hex(restored.sha256),'INVALID_RESTORE_RECEIPT');
      state.changeTask(id,'restoring','restored');
      return {status:'RESTORED'};
    } catch (error) {
      state.changeTask(id,'restoring','review_required');
      return {status:'REVIEW_REQUIRED',reason:publicError(error)};
    }
  });
}

async function executeLockedCommand(c,state,ops) {
  if(c.command==='STATUS') return {status:'OK',...state.status(),paidExecution:false,scope:'LOCAL_GRANTS_TEST_ONLY'};
  if(c.command==='PROJECTS') return {status:'OK',projects:await ops.projects()};
  if(c.command==='TASK') {
    check(!state.active(),'ACTIVE_TASK_EXISTS');
    check(allowed(c.project,c.file),'PROJECT_NOT_ALLOWED');
    await ops.preflight(c.project,c.file,true);
    const d=await ops.prepare(c.project,c.file,c.task);
    check(uuid(d.id)&&hex(d.digest)&&d.project===c.project&&d.file===c.file,'INVALID_DRAFT');
    const generation=await ops.generation(c.project,c.file);
    check(typeof generation==='string'&&generation.length>0,
      'INVALID_GRANT_GENERATION');

    state.createTask({...d,generation});
    try {
      const r=await ops.send(d);
      check(r?.status==='sent'&&r.id===d.id&&r.digest===d.digest&&positive(r.issueId)&&positive(r.number),'INVALID_SEND_RECEIPT');
      state.changeTask(d.id,'sending','submitted',{issueId:r.issueId,number:r.number});
      return {status:'SUBMITTED',id:d.id,issueId:r.issueId,number:r.number};
    } catch(e) {
      state.changeTask(d.id,'sending','review_required');
      return {status:'REVIEW_REQUIRED',id:d.id,reason:publicError(e)};
    }
  }
  const t=state.task(c.id);
  check(t&&allowed(t.project,t.file),'UNKNOWN_TASK');
  if(c.command==='REJECT') {
    check(['submitted','previewed'].includes(t.stage),'TASK_STATE_CONFLICT');
    state.changeTask(t.id,t.stage,'rejected');
    return {status:'REJECTED',id:t.id,workerCancelled:false};
  }
  if(c.command==='PREVIEW') {
    if(t.stage==='no_changes') return {status:'NO_CHANGES',id:t.id};
    check(['submitted','previewed'].includes(t.stage),'TASK_STATE_CONFLICT');
    await ops.preflight(t.project,t.file,false);
    check(t.generation &&
      t.generation===await ops.generation(t.project,t.file),
      'GRANT_GENERATION_CHANGED');
    const p=normalizePlan(await ops.preview(t.id),t);
    if(p.status==='NO_CHANGES') {
      state.changeTask(t.id,t.stage,'no_changes');
      return {status:'NO_CHANGES',id:t.id,project:t.project,file:t.file,sha256:p.before.sha256};
    }
    state.changeTask(t.id,t.stage,'previewed',{planHash:planHash(p),approval:p.approval});
    return p;
  }
  if(c.command==='APPROVE') {
    if(t.stage==='no_changes') return {status:'NO_CHANGES',id:t.id};
    check(t.stage==='previewed','PREVIEW_REQUIRED');
    check(c.approval===t.approval,'APPROVAL_MISMATCH');
    await ops.preflight(t.project,t.file,false);
    check(t.generation &&
      t.generation===await ops.generation(t.project,t.file),
      'GRANT_GENERATION_CHANGED');
    const p=normalizePlan(await ops.preview(t.id),t);
    check(p.status==='AWAITING_APPROVAL'&&p.approval===c.approval&&planHash(p)===t.planHash,'PREVIEW_CHANGED');
    check(state.previewPublished(p),'PREVIEW_NOT_PUBLISHED');
    state.changeTask(t.id,'previewed','applying');
    try {
      const r=await ops.apply(t.id,c.approval);
      check(r?.status==='applied'&&r.id===t.id&&r.issueId===t.issueId&&r.project===t.project&&
        r.file===t.file&&r.approval===c.approval&&r.before===p.before.sha256&&r.after===p.after.sha256&&
        r.backup===t.id+'.before','INVALID_APPLY_RECEIPT');
      state.changeTask(t.id,'applying','applied');
      return {status:'APPLIED',id:t.id,project:t.project,file:t.file,before:r.before,after:r.after,backup:r.backup};
    } catch(e) {
      state.changeTask(t.id,'applying','review_required');
      return {status:'REVIEW_REQUIRED',id:t.id,reason:publicError(e)};
    }
  }
  throw Error('INVALID_COMMAND');
}

// Publication is journaled before POST. An unconfirmed POST is never retried blindly.
export async function processIssue(issue,ctx) {
  const {ops}=ctx;

  if(typeof ops.withPolicyLock==='function') {
    return ops.withPolicyLock(
      ()=>processLockedIssue(issue,ctx)
    );
  }

  return processLockedIssue(issue,ctx);
}

async function processLockedIssue(issue,{state,ops,api,owner,repositoryUrl,desktopReview,onPreviewPublished}) {
  const c=parseIssue(issue,owner,repositoryUrl,state.after);
  if(!c) return 'IGNORED';
  if(desktopReview && c.command.command==='APPROVE') return 'IGNORED';
  if(state.claim(c)) {
    let result;
    try {result=await executeLockedCommand(c.command,state,ops);}
    catch(e) {result={status:'REJECTED',reason:publicError(e)};}
    state.finish(c.issueId,result);
  }
  let row=state.control(c.issueId);
  if(row.stage==='running') return 'REVIEW_REQUIRED';
  const base='/issues/'+c.number;
  const marker='NULL Bridge Control RESULT | '+c.requestId+' | '+c.issueId;
  const body=marker+'\n\n'+row.result;
  if(row.stage==='closed') return 'ALREADY_CLOSED';
  if(row.stage==='suppressed') {
    return 'PUBLICATION_SUPPRESSED';
  }
  if(row.stage==='ready'||row.stage==='publishing'||row.stage==='published') {
    const comments=await api(base+'/comments?per_page=100');
    check(Array.isArray(comments)&&comments.length<100,'COMMENTS_REVIEW_REQUIRED');
    const matches=comments.filter(x=>x.user?.login===owner&&typeof x.body==='string'&&x.body.startsWith(marker));
    check(matches.length<=1 && matches.every(x=>x.body===body),'PUBLICATION_CONFLICT');
    if(matches.length===1) {
      if(row.stage!=='published') state.transition(c.issueId,row.stage,'published');
    } else {
      if(row.stage!=='ready') return 'PUBLICATION_REVIEW_REQUIRED';

      const pending=JSON.parse(row.result);

      if(pending.status==='AWAITING_APPROVAL') {
        const task=state.task(pending.id);

        try {
          check(task?.stage==='previewed',
            'PREVIEW_NOT_ACTIVE');

          check(task.project===pending.project &&
            task.file===pending.before?.file &&
            task.file===pending.after?.file &&
            task.planHash===planHash(pending),
            'PREVIEW_CHANGED');

          await ops.preflight(
            task.project,task.file,false
          );

          check(task.generation &&
            task.generation===await ops.generation(
              task.project,task.file
            ),'GRANT_GENERATION_CHANGED');
        } catch {
          state.transition(
            c.issueId,'ready','suppressed'
          );
          return 'PUBLICATION_SUPPRESSED';
        }
      }

      state.transition(c.issueId,'ready','publishing');
      const sent=await api(base+'/comments','POST',{body});
      check(sent?.body===body&&sent.user?.login===owner&&positive(sent.id),'PUBLICATION_REVIEW_REQUIRED');
      state.transition(c.issueId,'publishing','published');
      if (pending.status==='AWAITING_APPROVAL') onPreviewPublished?.();
    }
    const closed=await api(base,'PATCH',{state:'closed'});
    check(closed?.id===c.issueId&&closed.state==='closed','CLOSE_REVIEW_REQUIRED');
    state.transition(c.issueId,'published','closed');
    return 'CLOSED';
  }
  throw Error('INVALID_CONTROL_STAGE');
}

function safeFile(file,role) {
  const st=fs.lstatSync(file);
  assertSafeFile(file,st,'controller',role);
  return st;
}
function safeDir(dir) {
  const st=fs.lstatSync(dir);
  check(st.isDirectory()&&!st.isSymbolicLink()&&fs.realpathSync.native(dir)===dir,'UNSAFE_DIRECTORY');
}
function readConfig(root) {
  const file=path.join(root,'bridge.config.json');
  check(safeFile(file,'configuration').size<=65536,'CONFIG_LIMIT');
  const c=JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));
  return githubIdentity(c.transport);
}
function githubIdentity(t) {
  check(t?.tokenEnv===TOKEN&&Array.isArray(t.allowedUsers)&&t.allowedUsers.length===1&&
    /^[a-zA-Z0-9-]{1,39}$/.test(t.allowedUsers[0])&&
    typeof t.repository==='string'&&/^[a-zA-Z0-9-]{1,39}\/[\w.-]{1,100}$/.test(t.repository)&&
    !/^\.{1,2}$/.test(t.repository.split('/')[1]),'INVALID_CONFIG');
  return {repo:t.repository,owner:t.allowedUsers[0]};
}
export async function makeOps(root,dataDir,identity,token,{allowModelProbe=true}={}) {
  const codeRoot=fs.realpathSync.native(path.dirname(fileURLToPath(import.meta.url)));
  const {prepare}=await import('./draft-dev20.mjs');
  const {checkRestoration,restore}=await import('./apply-dev20.mjs');
  const {select,list}=await import('./project-registry-dev20.mjs');
  function scope(project,file) {
    check(allowed(project,file),
      'PROJECT_NOT_ALLOWED');
    authorize(root,project,file);
  }
  function guard() {
    check(json(readConfig(root))===json(identity),'CONFIG_CHANGED');
    const drafts=path.join(root,'.drafts-dev20');
    if(exists(drafts)) safeDir(drafts);
    check(!exists(path.join(drafts,'dev20-active.json')),'LOCAL_JOB_ACTIVE');
  }
  function run(name,args,auth=false) {
    guard();
    const env={...process.env};
    for(const k of Object.keys(env)) if([TOKEN,'GITHUB_TOKEN','GH_TOKEN','NODE_OPTIONS'].includes(k.toUpperCase())) delete env[k];
    env.NULL_BRIDGE_PROFILE_ROOT=fs.realpathSync.native(root);
    if(auth) env[TOKEN]=token;
    const script=path.join(codeRoot,name); safeFile(script,'child_script');
    const r=spawnSync(process.execPath,[script,...args],{cwd:root,env,encoding:'utf8',timeout:auth?120000:360000,
      maxBuffer:131072,windowsHide:true,stdio:['ignore','pipe','pipe']});
    if(r.status!==0) {
      const code=String(r.stderr??'').split(/\r?\n/).find(x=>/^[A-Z][A-Z_0-9]{1,79}$/.test(x));
      throw Error(code||'CHILD_FAILED');
    }
    try{return JSON.parse(r.stdout);}catch{throw Error('INVALID_CHILD_RESULT');}
  }
  return {
    async withPolicyLock(action) {
      const release=acquirePolicyLock(root);
      try {
        guard();
        return await action();
      } finally {
        release();
      }
    },
    projects:()=>remoteProjects(root),
    generation:(project,file)=>{
      guard();
      return grantGeneration(root,project,file);
    },
    preflight(project,file,health) {
      guard(); scope(project,file);
      if(health) {
        const f=path.join(dataDir,'health.sqlite');
        const model='openrouter/openrouter/free';

        function readHealth() {
          if(!exists(f)) return null;
          safeFile(f,'health_database');
          const db=new DatabaseSync(f,{readOnly:true});
          try {
            return db.prepare(
              'SELECT status,until_ms FROM probes WHERE model=?'
            ).get(model) ?? null;
          } finally {
            db.close();
          }
        }

        const fresh=h=>h &&
          Number.isSafeInteger(h.until_ms) &&
          h.until_ms>Date.now();

        let h=readHealth();

        if(!fresh(h)) {
          check(allowModelProbe,'MODEL_HEALTH_CHECK_REQUIRED');
          guard();
          scope(project,file);

          const script=path.join(codeRoot,'live.mjs');
          safeFile(script,'child_script');

          const env={...process.env};
          for(const k of Object.keys(env)) {
            if([TOKEN,'GITHUB_TOKEN','GH_TOKEN',
              'NODE_OPTIONS','NB_DIAG_TOKEN']
              .includes(k.toUpperCase())) delete env[k];
          }

          const result=spawnSync(
            process.execPath,[script],{
              cwd:root,
              env,
              encoding:'utf8',
              timeout:375000,
              maxBuffer:2000000,
              windowsHide:true,
              stdio:['ignore','pipe','pipe']
            }
          );

          check(!result.error && result.status===0,
            'HEALTH_REFRESH_FAILED');

          guard();
          scope(project,file);
          h=readHealth();
        }

        check(fresh(h)&&h.status==='OK',
          'MODEL_NOT_AVAILABLE');
      }
    },
    prepare:(project,file,task)=>{
      guard();
      scope(project,file);
      return prepare(root,project,file,task);
    },
    send:d=>run('transport-dev20.mjs',['--send',d.id,d.digest,identity.repo],true),
    preview:id=>run('transport-dev20.mjs',['--result',id]),
    apply:(id,approval)=>run('apply-dev20.mjs',['--apply',id,approval]),
    checkRestore:id=>checkRestoration(root,id),
    restore:task=>restore(root,task.id,task)
  };
}

export function prepareGitHubConnection(transport) {
  const identity=githubIdentity(transport);
  return {repository:identity.repo, owner:identity.owner,
    verify:(token,fetchRequest)=>github(identity,token,fetchRequest).verify()};
}

function github(identity,token,fetchRequest=fetch) {
  const base='https://api.github.com', url='/repos/'+identity.repo;
  async function request(route,method='GET',body) {
    const r=await fetchRequest(base+route,{method,redirect:'error',signal:AbortSignal.timeout(30000),
      headers:{Authorization:'Bearer '+token,Accept:'application/vnd.github+json','Content-Type':'application/json','X-GitHub-Api-Version':'2022-11-28'},
      body:body===undefined?undefined:json(body)});
    check(r.status===(method==='POST'?201:200),'GITHUB_HTTP_'+r.status);
    return r.json();
  }
  const api=async(endpoint,method,body)=>{
    if(method==='POST'||method==='PATCH') {
      const r=await request(url);
      check(r.full_name===identity.repo&&r.private===true&&r.has_issues===true&&r.archived===false,'REPOSITORY_REJECTED');
    }
    return request(url+endpoint,method,body);
  };
  return {api,repositoryUrl:base+url,async verify(){
    const u=await request('/user'), r=await request(url);
    check(u.login===identity.owner&&r.full_name===identity.repo&&r.private===true&&
      r.has_issues===true&&r.archived===false,'REPOSITORY_REJECTED');
  }};
}

async function reconcileUnsent(root,dataDir,id,confirmedId,state,ops) {
  check(uuid(id)&&id===confirmedId,'CONFIRM_TASK_ID');
  return ops.withPolicyLock(async()=>{
    const task=state.task(id);
    check(task?.stage==='review_required' && task.issueId===null && task.number===null &&
      task.planHash===null && task.approval===null && hex(task.digest),'TASK_STATE_CONFLICT');
    const {load}=await import('./draft-dev20.mjs');
    const draft=load(root,id);
    check(draft.digest===task.digest && draft.project===task.project && draft.file===task.file,'DRAFT_CHANGED');
    check(task.generation && task.generation===await ops.generation(task.project,task.file),'GRANT_GENERATION_CHANGED');
    const base=path.join(root,'.drafts-dev20',id);
    check(!exists(base+'.sending')&&!exists(base+'.receipt'),'SEND_EVIDENCE_EXISTS');

    const workerLock=path.join(dataDir,'instance-lock.sqlite');
    safeFile(workerLock,'worker_lock');
    const lock=new DatabaseSync(workerLock);
    try {
      try {lock.exec('PRAGMA busy_timeout=0; BEGIN IMMEDIATE');}
      catch {throw Error('WORKER_ACTIVE');}
      const file=path.join(dataDir,'state.sqlite');
      safeFile(file,'worker_database');
      const worker=new DatabaseSync(file,{readOnly:true});
      try {
        check(!worker.prepare('SELECT 1 FROM issue_state LIMIT 1').get() &&
          !worker.prepare('SELECT 1 FROM attempt_log LIMIT 1').get(),'WORKER_EVIDENCE_UNCERTAIN');
      } finally {worker.close();}
      check(load(root,id).digest===task.digest && !exists(base+'.sending') &&
        !exists(base+'.receipt'),'UNSENT_EVIDENCE_CHANGED');
      state.rejectUnsent(id,task.digest,task.generation);
      return {status:'REJECTED',reason:'VERIFIED_UNSENT'};
    } finally {lock.close();}
  });
}

async function decideLocal(root,command,id,version) {
  check(uuid(id)&&(command==='RECONCILE_UNSENT'?id===version:hex(version)),'INVALID_LOCAL_CONFIRMATION');
  check(typeof process.env.LOCALAPPDATA==='string'&&path.isAbsolute(process.env.LOCALAPPDATA),
    'LOCAL_STORAGE_UNAVAILABLE');
  const identity=readConfig(root);
  const dataDir=path.join(fs.realpathSync.native(process.env.LOCALAPPDATA),'NULL-Bridge');
  safeDir(dataDir);
  const file=path.join(dataDir,'controller-dev22.sqlite');
  safeFile(file,'controller_database');
  const lockFile=path.join(dataDir,'controller-dev22-lock.sqlite');
  if(exists(lockFile)) safeFile(lockFile,'controller_lock');
  const lock=new DatabaseSync(lockFile);
  let state;
  try {
    try { lock.exec('PRAGMA busy_timeout=0; BEGIN IMMEDIATE'); }
    catch { throw Error('DEV22_ALREADY_RUNNING'); }
    state=openState(file,{...identity,root});
    const ops=await makeOps(root,dataDir,identity,'');
    const result=command==='RECONCILE_UNSENT'?await reconcileUnsent(root,dataDir,id,version,state,ops):
      command==='WITHDRAW'?await withdrawSubmittedTask(id,version,state,ops):
      command==='RESTORE'?await restoreDisplayedTask(id,version,state,ops):
      await decideDisplayedPreview(command,id,version,state,ops);
    console.log(json(command==='RECONCILE_UNSENT'?result:{status:result.status}));
  } finally { try { state?.close(); } finally { lock.close(); } }
}

async function main() {
  const codeRoot=fs.realpathSync.native(path.dirname(fileURLToPath(import.meta.url)));
  const localCommand=process.argv[2]==='--reconcile-unsent'?'RECONCILE_UNSENT':
    process.argv[2]==='--approve-local'?'APPROVE':
    process.argv[2]==='--withdraw-local'?'WITHDRAW':process.argv[2]==='--reject-local'?'REJECT':process.argv[2]==='--restore-local'?'RESTORE':null;
  if (localCommand && process.argv.length===5)
    return decideLocal(fs.realpathSync.native(runtimeProfile(import.meta.url)),localCommand,process.argv[3],process.argv[4]);
  const mode=process.argv[2];check(process.argv.length===3&&['--check','--start'].includes(mode),'INVALID_ARGUMENTS');
  const root=fs.realpathSync.native(runtimeProfile(import.meta.url));
  const identity=readConfig(root);
  for(const name of ['draft-dev20.mjs','transport-dev20.mjs','apply-dev20.mjs','project-registry-dev20.mjs']) safeFile(path.join(codeRoot,name),'child_script');
  safeFile(path.join(root,'projects-dev15.json'),'project_registry');
  const ops=await makeOps(root,'',identity,'');
  const listed=await ops.projects();
  check(Array.isArray(listed),'INVALID_REMOTE_PROJECTS');
  if(mode==='--check') {
    for(const p of listed.filter(p=>p.enabled)) {
      for(const file of p.writable) {
        await ops.preflight(p.id,file,false);
      }
    }
    console.log(json({status:'DEV22_OFFLINE_OK',projects:listed,networkRequests:0,aiExecutions:0}));
    return;
  }
  const token=process.env[TOKEN];check(typeof token==='string'&&/^[\w-]+$/.test(token),'TOKEN_REQUIRED');
  check(typeof process.env.LOCALAPPDATA==='string'&&path.isAbsolute(process.env.LOCALAPPDATA),'LOCAL_STORAGE_UNAVAILABLE');
  const dataDir=path.join(fs.realpathSync.native(process.env.LOCALAPPDATA),'NULL-Bridge');safeDir(dataDir);
  const lockFile=path.join(dataDir,'controller-dev22-lock.sqlite');
  if(exists(lockFile)) safeFile(lockFile,'controller_lock');
  const lock=new DatabaseSync(lockFile);
  const stop=listenForRuntimeStop();
  let state;
  try {
    try{lock.exec('PRAGMA busy_timeout=0; BEGIN IMMEDIATE');}
    catch{throw Error('DEV22_ALREADY_RUNNING');}
    const file=path.join(dataDir,'controller-dev22.sqlite');
    if(exists(file)) safeFile(file,'controller_database');
    if(stop.requested) return;
    const gh=github(identity,token);await gh.verify();
    if(stop.requested) return;
    state=openState(file,{...identity,root});state.recover();
    const realOps=await makeOps(root,dataDir,identity,token,{
      allowModelProbe:process.env.NULL_BRIDGE_DESKTOP_REVIEW!=='1'
    });
    console.log('DEV22_CONTROLLER_STARTED | FREE | LOCAL_GRANTS_TEST_ONLY | APPROVAL_REQUIRED');
    console.log('CONTROL_EPOCH '+new Date(state.after).toISOString());
    stop.ready('controller');
    while(!stop.requested) {
      try {
        check(json(readConfig(root))===json(identity),'CONFIG_CHANGED');
        await gh.verify();
        if(stop.requested) break;
        const issues=await gh.api('/issues?state=open&per_page=100');
        check(Array.isArray(issues)&&issues.length<100,'ISSUE_PAGINATION_REVIEW_REQUIRED');
        for(const issue of issues.sort((a,b)=>a.number-b.number)) {
          if(stop.requested) break;
          if(typeof issue.title!=='string'||!issue.title.startsWith('NULL Bridge Control ')) continue;
          try {
            const fresh=await gh.api('/issues/'+issue.number);
            if(stop.requested) break;
            const status=await processIssue(fresh,{state,ops:realOps,api:gh.api,owner:identity.owner,
              repositoryUrl:gh.repositoryUrl,desktopReview:process.env.NULL_BRIDGE_DESKTOP_REVIEW==='1',
              onPreviewPublished:process.env.NULL_BRIDGE_DESKTOP_REVIEW==='1'?stop.previewPublished:undefined});
            if(status!=='IGNORED') console.log('CONTROL',issue.number,status);
          } catch(e) {console.error('CONTROL',issue.number,publicError(e));}
        }
      } catch(e) {console.error('POLL',publicError(e));}
      await stop.wait(10000);
    }
  } finally {
    try {try {state?.close();} finally {lock.close();}}
    finally {stop.dispose();}
  }
}
if(process.argv[1]&&pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url) {
  try{await main();}catch(e){console.error(publicError(e));process.exitCode=1;}
}
