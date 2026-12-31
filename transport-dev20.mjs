
import fs from 'node:fs';
import {dirname,join,isAbsolute,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {load,prepare,previewDraft} from './draft-dev20.mjs';
import {runtimeProfile,assertSafeFile} from './runtime-profile.mjs';

const json=JSON.stringify, real=fs.realpathSync.native;
const positive=n=>Number.isSafeInteger(n)&&n>0;
const exists=p=>fs.lstatSync(p,{throwIfNoEntry:false});
const check=(ok,msg)=>{if(!ok) throw Error(msg);};

function regular(p,role){
  const s=fs.lstatSync(p);
  assertSafeFile(p,s,'transport',role);
  return s;
}

function read(p,role){
  const s=regular(p,role);
  check(s.size<=65536,'FILE_LIMIT');
  const fd=fs.openSync(p,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
  try{
    const same=t=>check(t.isFile()&&t.dev===s.dev&&t.ino===s.ino&&t.nlink===1&&
      t.size===s.size&&t.ctimeMs===s.ctimeMs&&t.mtimeMs===s.mtimeMs,'FILE_CHANGED');
    same(fs.fstatSync(fd));
    const bytes=Buffer.alloc(s.size);
    check(fs.readSync(fd,bytes,0,s.size,0)===s.size,'SHORT_READ');
    const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
    same(fs.fstatSync(fd)); same(regular(p,role));
    return text;
  }finally{fs.closeSync(fd);}
}

function record(p,data,role){
  fs.writeFileSync(p,json(data),{flag:'wx',mode:0o600,flush:true});
  if(process.platform!=='win32'){
    const fd=fs.openSync(dirname(p),'r');
    try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
  }
  check(read(p,role)===json(data),'RECORD_CHANGED');
}

function info(root,id){
  const {digest,job}=load(root,id);
  const base=real(root), name=join(base,'.drafts-dev20',id);
  const {repository:repo,allowedUsers,tokenEnv}=JSON.parse(read(join(base,'bridge.config.json'),'configuration')).transport;
  check(tokenEnv==='NULL_BRIDGE_GITHUB_TOKEN'&&Array.isArray(allowedUsers)&&allowedUsers.length===1&&
    typeof allowedUsers[0]==='string'&&/^[a-zA-Z0-9-]{1,39}$/.test(allowedUsers[0]),'INVALID_OWNER');
  check(typeof repo==='string'&&/^[a-zA-Z0-9-]{1,39}\/[\w.-]{1,100}$/.test(repo)&&
    !/^\.{1,2}$/.test(repo.split('/')[1]),'INVALID_REPOSITORY');
  const title='NULL Bridge Job '+BigInt('0x'+id.replaceAll('-',''));
  return {meta:{id,digest,repo,login:allowedUsers[0],title},job,
    lock:name+'.sending',done:name+'.receipt'};
}

async function send(root,id,digest,expected,token,request){
  const {meta,job,lock,done}=info(root,id), {repo,login,title}=meta;
  check(digest===meta.digest,'DIGEST_MISMATCH');
  check(repo===expected,'REPO_MISMATCH');
  check(!exists(done),'ALREADY_SENT');
  check(!exists(lock),'REVIEW_REQUIRED');
  check(typeof token==='string'&&/^[\w-]+$/.test(token),'TOKEN_REQUIRED');
  const url='https://api.github.com', api='/repos/'+repo;
  async function github(route,body){
    const res=await request(url+route,{method:body?'POST':'GET',body:json(body),
      redirect:'error',signal:AbortSignal.timeout(30000),headers:{
        Authorization:'Bearer '+token,Accept:'application/vnd.github+json',
        'Content-Type':'application/json','X-GitHub-Api-Version':'2022-11-28'}});
    check(res.status===(body?201:200),'GITHUB_HTTP_'+res.status);
    return res.json();
  }
  check((await github('/user')).login===login,'LOGIN_MISMATCH');
  const r=await github(api);
  check(r.full_name===repo&&r.private===true&&r.has_issues===true&&r.archived===false,'REPOSITORY_REJECTED');
  check(json(info(root,id).meta)===json(meta),'DRAFT_OR_CONFIG_CHANGED');
  try{
    record(lock,meta,'send_lock');
    check(!exists(done),'REVIEW_REQUIRED');
    const body=json(job), issue=await github(api+'/issues',{title,body});
    const {id:issueId,number}=issue;
    check(positive(issueId)&&positive(number)&&!issue.pull_request&&issue.user?.login===login&&
      issue.title===title&&issue.body===body&&issue.repository_url===url+api,'ISSUE_MISMATCH');
    const receipt={...meta,issueId,number};
    record(done,receipt,'send_receipt');
    return {status:'sent',...receipt};
  }catch{throw Error('REVIEW_REQUIRED');}
}

function result(root,id,local){
  const {meta,job,lock,done}=info(root,id);
  check(exists(lock),'NOT_SENT');
  check(read(lock,'send_lock')===json(meta)&&exists(done),'REVIEW_REQUIRED');
  const raw=read(done,'send_receipt'), {issueId,number}=JSON.parse(raw);
  check(positive(issueId)&&positive(number)&&raw===json({...meta,issueId,number}),'INVALID_RECEIPT');
  check(local&&isAbsolute(local),'LOCAL_STORAGE_UNAVAILABLE');
  const file=join(real(local),'NULL-Bridge','state.sqlite');
  check(exists(file),'RESULT_NOT_PUBLISHED');
  regular(file,'worker_database');
  const db=new DatabaseSync(file,{readOnly:true});
  try{
    db.exec('PRAGMA busy_timeout=5000');
    const row=db.prepare('SELECT status,result FROM issue_state WHERE id=?').get(issueId);
    check(row?.status==='published','RESULT_NOT_PUBLISHED');
    const r=JSON.parse(row.result), p=r.budgetPolicy;
    if(r.error&&r.attempts?.at(-1)?.code==='INVALID_SCHEMA'&&r.requestDigest===createHash('sha256').update(json(job)).digest('hex'))throw Error('INVALID_SCHEMA'); check(!r.error&&r.budget==='free'&&p?.paidExecution===false&&
      p.paidFallback===false&&p.reserved===0,'RESULT_POLICY_REJECTED');
    const expectedDigest=createHash('sha256')
      .update(json(job)).digest('hex');
    check(r.requestDigest===expectedDigest,
      'REQUEST_DIGEST_MISMATCH');
    const plan=previewDraft(root,id,r.answer);
    check(json(info(root,id).meta)===json(meta),'DRAFT_OR_CONFIG_CHANGED');
    return {status:'awaiting_approval',issueId,number,...plan};
  }finally{db.close();}
}

async function wait(root,id){
  const until=Date.now()+90000;
  for(;;) try{return result(root,id,process.env.LOCALAPPDATA);}
  catch(e){
    if(e.message!=='RESULT_NOT_PUBLISHED'||Date.now()>=until) throw e;
    await new Promise(resolve=>setTimeout(resolve,3000));
  }
}

async function test(){
  const root=fs.mkdtempSync(join(tmpdir(),'dev17-')), repo='org/example', login='tester';
  try{
    const p={enabled:true,path:'projects/a',readable:['x.js'],writable:['x.js']};
    const src=join(root,p.path,'x.js'), dir=join(root,'NULL-Bridge');
    fs.mkdirSync(dirname(src),{recursive:true}); fs.writeFileSync(src,'old');
    fs.writeFileSync(join(root,'projects-dev15.json'),json({projects:{a:p}}));
    const transport={repository:repo,allowedUsers:[login],tokenEnv:'NULL_BRIDGE_GITHUB_TOKEN'};
    fs.writeFileSync(join(root,'bridge.config.json'),json({transport}));
    const make=()=>prepare(root,'a','x.js','fix'), d=make(), get=()=>result(root,d.id,root);
    let posts=0, hidden=false, fail=false;
    const api='https://api.github.com', repository_url=api+'/repos/'+repo;
    async function fake(url,o){
      assert.equal(o.redirect,'error');
      if(url===api+'/user') return {status:200,json:()=>({login})};
      if(url===repository_url) return {status:200,json:()=>({full_name:repo,private:hidden,has_issues:true,archived:false})};
      posts++;
      assert.equal(url,repository_url+'/issues'); assert.equal(o.method,'POST');
      if(fail) throw Error('timeout');
      const issue=JSON.parse(o.body);
      assert.match(issue.title,/^NULL Bridge Job \d+$/); assert.equal(issue.body,json(d.job));
      return {status:201,json:()=>({...issue,id:70,number:4,user:{login},repository_url})};
    }
    const post=(x=d,r=repo)=>send(root,x.id,x.digest,r,'mock',fake);
    await assert.rejects(post({...d,digest:'wrong'}),/DIGEST/);
    await assert.rejects(post(d,'org/other'),/REPO_MISMATCH/);
    await assert.rejects(post(),/REPOSITORY_REJECTED/); assert.equal(posts,0);
    hidden=true; assert.equal((await post()).issueId,70);
    await assert.rejects(post(),/ALREADY_SENT/); assert.equal(posts,1);
    const lost=make(); fail=true;
    for(let i=0;i<2;i++) await assert.rejects(post(lost),/REVIEW_REQUIRED/);
    assert.equal(posts,2);
    fs.mkdirSync(dir);
    const db=new DatabaseSync(join(dir,'state.sqlite'));
    try{
      db.exec('CREATE TABLE issue_state(id INTEGER PRIMARY KEY,status TEXT,result TEXT)');
      const answer=json({text:'new'});
      const budgetPolicy={paidExecution:false,paidFallback:false,reserved:0};
      const good={answer,budget:'free',budgetPolicy,
        requestDigest:createHash('sha256')
          .update(json(d.job)).digest('hex')};
      const put=(r=good,status='published',id=70)=>db.prepare('REPLACE INTO issue_state VALUES(?,?,?)').run(id,status,json(r));
      put(good,'published',4); put(good,'ready'); assert.throws(get,/NOT_PUBLISHED/);
      put({...good,error:'failed'}); assert.throws(get,/POLICY/);
      put({...good,budget:'paid'}); assert.throws(get,/POLICY/);
      put({...good,requestDigest:undefined});
      assert.throws(get,/REQUEST_DIGEST_MISMATCH/);
      put({...good,requestDigest:'0'.repeat(64)});
      assert.throws(get,/REQUEST_DIGEST_MISMATCH/);
      put(); assert.equal(get().after.text,'new'); assert.equal(fs.readFileSync(src,'utf8'),'old');
      fs.writeFileSync(src,'changed'); assert.throws(get,/STALE/);
      await assert.rejects(post(),/STALE/);
    }finally{db.close();}
  }finally{fs.rmSync(root,{recursive:true,force:true,maxRetries:3});}
  console.log('DEV20_TRANSPORT_TEST_OK');
}

if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  const [mode,...a]=process.argv.slice(2);
  try{
    if(mode==='--test'&&!a.length) await test();
    else if(mode==='--send'&&a.length===3)
      console.log(json(await send(runtimeProfile(import.meta.url),...a,process.env.NULL_BRIDGE_GITHUB_TOKEN,fetch)));
    else if(mode==='--result'&&a.length===1)
      console.log(json(await wait(runtimeProfile(import.meta.url),a[0]),null,2));
    else throw Error('INVALID_ARGUMENTS');
  }catch(e){
    console.error(/^[A-Z_0-9]+$/.test(e.message)?e.message:(e.code||'DEV17_FAILED'));
    process.exitCode=1;
  }
}

