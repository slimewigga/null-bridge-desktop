const fs=require('fs'),p=require('path'),cp=require('child_process'),http=require('http'),{randomUUID}=require('crypto')
const sleep=ms=>new Promise(r=>setTimeout(r,ms))
const check=(v,m='INVALID_DATA')=>{if(!v)throw Error(m)}
const model='openrouter/openrouter/free'
const MAX_REQUEST_BYTES=65536
const read=(f,max=2000000)=>{
 const st=fs.lstatSync(f)
 check(st.isFile()&&st.nlink===1&&st.size<=max&&fs.realpathSync.native(f)===f)
 return fs.readFileSync(f,'utf8')
}
const put=(f,v)=>{fs.writeFileSync(f+'.tmp',v,{flag:'wx'});for(let n=0;;n++){try{fs.renameSync(f+'.tmp',f);break}catch(e){if(!['EBUSY','EPERM','EACCES'].includes(e.code)||n>=40)throw e;Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,250)}}}
function publishResponse(dir,data){
 // Windows Sandbox can lock host-side renames while the folder is mapped.
 fs.writeFileSync(p.join(dir,'response'),data,{flag:'wx'});
 fs.writeFileSync(p.join(dir,'response.ready'),'',{flag:'wx'});
}
const xml=s=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
function config(i,o){
return '<Configuration>'+['Networking','VGpu','ClipboardRedirection','AudioInput','VideoInput','PrinterRedirection'].map(x=>'<'+x+'>Disable</'+x+'>').join('')+'<MappedFolders>'+[i,o].map((x,n)=>'<MappedFolder><HostFolder>'+xml(x)+'</HostFolder><SandboxFolder>C:\\NB'+n+'</SandboxFolder><ReadOnly>'+(!n)+'</ReadOnly></MappedFolder>').join('')+'</MappedFolders><LogonCommand><Command>cmd.exe /c C:\\NB0\\boot.cmd</Command></LogonCommand></Configuration>'
}
async function guest(){
 const i='C:\\NB0',o='C:\\NB1',a=JSON.parse(read(i+'\\args.json'))
 const cli=i+'\\opencode.exe'
 const v=cp.execFileSync(cli,['--version'],{encoding:'utf8'}).trim()
 check(/^(?:opencode\s+)?v?\d+\.\d+\.\d+$/i.test(v),'VERSION')
 let denied=false
 try{fs.writeFileSync(i+'\\test','x',{flag:'wx'})}catch(e){denied=['EACCES','EPERM','EROFS'].includes(e.code)}
 check(denied,'INPUT_WRITABLE')
 if(a[0]==='--version'){put(o+'\\result',v);return}
 let used=false
 const server=http.createServer(async(req,res)=>{
 try{
 check(!used&&req.method==='POST'&&req.url==='/v1/chat/completions')
 used=true
 let body=''
 req.setEncoding('utf8')
 let bytes=0
 for await(const b of req){bytes+=Buffer.byteLength(b);check(bytes<=MAX_REQUEST_BYTES);body+=b}
 const q=JSON.parse(body)
 check(q.stream===true&&q.model==='openrouter/free')
 put(o+'\\request',JSON.stringify(q.messages))
 for(let n=0;n<1500&&!fs.existsSync(i+'\\response.ready');n++)await sleep(100)
 check(fs.existsSync(i+'\\response.ready'),'RESPONSE_TIMEOUT')
 const data=read(i+'\\response')
 res.writeHead(200,{'Content-Type':'text/event-stream'});res.end(data)
 }catch{res.writeHead(502);res.end()}
 })
 await new Promise(r=>server.listen(0,'127.0.0.1',r))
 const cfg={enabled_providers:['openrouter'],provider:{openrouter:{options:{apiKey:'local-only',baseURL:'http://127.0.0.1:'+server.address().port+'/v1'},models:{'openrouter/free':{name:'Free'}}}},agent:{'bridge-text':{mode:'primary',permission:{'*':'deny'}}}}
 fs.writeFileSync('opencode.json',JSON.stringify(cfg))
 if(a[0]==='models'){
 const list=cp.execFileSync(cli,['models'],{encoding:'utf8',env:{...process.env,OPENROUTER_API_KEY:'local-only',OPENCODE_DISABLE_MODELS_FETCH:'true',OPENCODE_DISABLE_AUTOUPDATE:'true'}})
 check(list.split(/\r?\n/).some(x=>x.trim()===model))
 put(o+'\\result',model+'\n');return
 }
 const child=cp.spawn(cli,a,{env:{...process.env,OPENROUTER_API_KEY:'local-only',OPENCODE_DISABLE_MODELS_FETCH:'true',OPENCODE_DISABLE_AUTOUPDATE:'true'},stdio:['ignore','pipe','ignore']})
 let out=''
 child.stdout.setEncoding('utf8')
 child.stdout.on('data',b=>{out+=b;if(out.length>1000000)child.kill()})
 const code=await new Promise(r=>child.on('close',r))
 server.close()
 check(code===0&&used&&out.length<=1000000,'CLI_FAILED')
 put(o+'\\result',out)
}
function payload(messages,prompt){
 check(Array.isArray(messages)&&messages.length<=32&&typeof prompt==='string'&&prompt.length>0)
 const normalized=messages.map(message=>{
  check(message&&['system','user','assistant','developer'].includes(message.role))
  const {role,content}=message
  check(typeof content==='string'||Array.isArray(content)&&content.every(c=>c?.type==='text'&&typeof c.text==='string'))
  return {role,content:typeof content==='string'?content:content.map(c=>c.text).join('\n')}
 })
 check(normalized.some(m=>m.role==='user'&&m.content.includes(prompt)))
 return {model:'openrouter/free',stream:true,max_tokens:2048,messages:normalized}
}
function serializeRequest(messages,prompt){
 const body=JSON.stringify(payload(messages,prompt))
 check(Buffer.byteLength(body)<=MAX_REQUEST_BYTES,'REQUEST_LIMIT')
 return body
}
async function readCompletionStream(body,onGeneration){
 const chunks=[]
 const decoder=new TextDecoder('utf-8',{fatal:true})
 let bytes=0, pending='', generation
 for await(const chunk of body){
  bytes+=chunk.byteLength
  check(bytes<=2000000,'RESPONSE_LIMIT')
  chunks.push(chunk)
  if(!onGeneration)continue
  pending+=decoder.decode(chunk,{stream:true})
  let boundary
  while((boundary=/\r?\n\r?\n/.exec(pending))){
   const event=pending.slice(0,boundary.index)
   pending=pending.slice(boundary.index+boundary[0].length)
   const data=event.split(/\r?\n/).filter(line=>line.startsWith('data:'))
    .map(line=>line.slice(5).trimStart()).join('\n')
   if(!data||data==='[DONE]')continue
   const packet=JSON.parse(data)
   if(packet?.object!=='chat.completion.chunk')continue
   const {id,model}=packet
   check(typeof id==='string'&&typeof model==='string','INVALID_GENERATION')
   if(generation){
    check(generation.id===id&&generation.model===model,'GENERATION_MISMATCH')
   }else{
    check(await onGeneration({id,model})!==false,'GENERATION_NOT_SAVED')
    generation={id,model}
   }
  }
 }
 if(onGeneration){
  pending+=decoder.decode()
  check(!pending.trim(),'INCOMPLETE_EVENT')
  check(generation,'GENERATION_MISSING')
 }
 return Buffer.concat(chunks)
}
const sandboxPolls=1100, pollMs=100, providerTimeoutMs=60000
const shutdownTimeoutMs=20000
const sandboxDeadlineMs=sandboxPolls*pollMs+shutdownTimeoutMs+15000
async function waitForSandboxExit(closed, timeout=shutdownTimeoutMs){
 let timer
 try{
  const result=await Promise.race([closed,new Promise(resolve=>{timer=setTimeout(()=>resolve(null),timeout)})])
  check(result!==null,'WSB_EXIT_TIMEOUT')
  check(result.code===0&&!result.signal,'WSB_EXIT_FAILED')
 }finally{clearTimeout(timer)}
}
const completionDeadlineMs=sandboxDeadlineMs+providerTimeoutMs
async function host(cli,a,mock=false,onGeneration,mark=()=>{}){
 const listing=a.length===1&&a[0]==='models'
 const probe=a.length===1&&a[0]==='--version'
 check(probe||listing||a.length===9&&a.slice(0,-1).join(' ')==='run --standalone --agent bridge-text --model '+model+' --format json','ROUTE_BLOCKED')
 const key=process.env.OPENROUTER_API_KEY
 check(probe||listing||mock||key,'HOST_KEY_MISSING')
 const root=p.join(process.env.LOCALAPPDATA,'NULL-Bridge','wsb-'+randomUUID()),i=p.join(root,'in'),o=p.join(root,'out')
 let launch
 try{
 fs.mkdirSync(i,{recursive:true});fs.mkdirSync(o)
 for(const [src,name] of [[cli,'opencode.exe'],[process.execPath,'node.exe'],[__filename,'guest.cjs']])fs.copyFileSync(src,p.join(i,name))
 put(p.join(i,'args.json'),JSON.stringify(a))
 put(p.join(i,'boot.cmd'),'@echo off\r\nmkdir C:\\NBWork\r\ncd /d C:\\NBWork || exit /b 1\r\nC:\\NB0\\node.exe C:\\NB0\\guest.cjs\r\nshutdown.exe /s /t 0\r\n')
 const w=p.join(root,'bridge.wsb')
 put(w,config(i,o))
 const env={SystemRoot:process.env.SystemRoot,TEMP:process.env.TEMP,LOCALAPPDATA:process.env.LOCALAPPDATA,USERPROFILE:process.env.USERPROFILE,PATH:p.join(process.env.SystemRoot,'System32')}
 launch=cp.spawn(p.join(env.SystemRoot,'System32','WindowsSandbox.exe'),[w],{env,stdio:'ignore',detached:true})
 let launchFailed=false
 const closed=new Promise(resolve=>{
  launch.once('error',()=>{launchFailed=true;resolve({code:null})})
  launch.once('close',(code,signal)=>resolve({code,signal}))
 })
 mark('WSB_LAUNCH')
 let sent=false,answered=false
 for(let k=0;k<sandboxPolls;k++){
 await sleep(pollMs)
 if(launchFailed)throw Error('WSB_LAUNCH_FAILED')
 if(fs.existsSync(p.join(o,'error')))throw Error('GUEST_FAILED')
 if(fs.existsSync(p.join(o,'result'))){
 const result=read(p.join(o,'result'))
 check(probe?/^(?:opencode\s+)?v?\d+\.\d+\.\d+$/i.test(result):listing?result===model+'\n':answered)
 mark('WSB_RESULT')
 await waitForSandboxExit(closed)
 mark('WSB_EXIT_OK')
 return result
 }
 if(!probe&&!listing&&!sent&&fs.existsSync(p.join(o,'request'))){
 sent=true
 const body=serializeRequest(JSON.parse(read(p.join(o,'request'),MAX_REQUEST_BYTES)),a.at(-1))
 if(mock){
 const header={id:'gen-test',object:'chat.completion.chunk',created:123,model:'openrouter/free'}
 const events=[
  {...header,choices:[{index:0,delta:{role:'assistant',content:'BRIDGE_OFFLINE_OK'},finish_reason:null}]},
  {...header,choices:[{index:0,delta:{},finish_reason:'stop'}]},
  {...header,choices:[],usage:{prompt_tokens:17,completion_tokens:5,total_tokens:22}}
 ].map(event=>'data: '+JSON.stringify(event)+'\n\n').join('')+'data: [DONE]\n\n'
 publishResponse(i,await readCompletionStream([Buffer.from(events)],onGeneration));answered=true;continue
 }
 mark('PROVIDER_POST_START')
 const res=await fetch('https://openrouter.ai/api/v1/chat/completions',{method:'POST',redirect:'error',signal:AbortSignal.timeout(providerTimeoutMs),headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},body})
 mark('PROVIDER_HTTP_RECEIVED')
 check(res.ok&&res.headers.get('content-type')?.includes('text/event-stream'),'BROKER_FAILED')
 publishResponse(i,await readCompletionStream(res.body,onGeneration));answered=true
 mark('PROVIDER_SSE_PUBLISHED')
 }
 }
 throw Error('WSB_TIMEOUT')
 }finally{
 launch?.unref()
 for(const n of ['request','result','error'])try{fs.unlinkSync(p.join(o,n))}catch{}
 for(const name of ['args.json','response.ready','response','node.exe','opencode.exe'])try{fs.unlinkSync(p.join(i,name))}catch{}
 }
}
function confirmGeneration(generation){
 return new Promise((resolve,reject)=>{
  if(!process.connected)return reject(Error('IPC_DISCONNECTED'))
  const cleanup=()=>{clearTimeout(timer);process.off('message',receive);process.off('disconnect',disconnected)}
  const receive=message=>{cleanup();message?.type==='generation-saved'?resolve(true):reject(Error('GENERATION_NOT_SAVED'))}
  const disconnected=()=>{cleanup();reject(Error('IPC_DISCONNECTED'))}
  const timer=setTimeout(()=>{cleanup();reject(Error('IPC_TIMEOUT'))},10000)
  process.once('message',receive)
  process.once('disconnect',disconnected)
  process.send({type:'generation',generation},error=>{if(error){cleanup();reject(Error('IPC_SEND_FAILED'))}})
 })
}
module.exports={payload,serializeRequest,readCompletionStream,confirmGeneration,config,host,brokerModel:model,sandboxDeadlineMs,completionDeadlineMs,waitForSandboxExit}
if(require.main===module){
 if(p.basename(__filename)==='guest.cjs')guest().then(()=>process.exit(0)).catch(()=>{put('C:\\NB1\\error','1');process.exit(1)})
 else host(process.argv[2],process.argv.slice(3),false,process.send?confirmGeneration:undefined,code=>console.error(code)).then(v=>{process.stdout.write(v);if(process.connected)process.disconnect()}).catch(e=>{console.error(['HOST_KEY_MISSING','ROUTE_BLOCKED','GUEST_FAILED','WSB_TIMEOUT','WSB_EXIT_TIMEOUT','WSB_EXIT_FAILED','WSB_LAUNCH_FAILED','BROKER_FAILED'].includes(e.message)?e.message:'ISOLATION_FAILED');process.exitCode=1;if(process.connected)process.disconnect()})
}
