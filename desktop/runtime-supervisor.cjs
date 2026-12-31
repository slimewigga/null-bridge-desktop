const {fork}=require('node:child_process');
const {isAbsolute,join}=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');

const entrypoints={controller:'controller-dev22.mjs',worker:'worker-v0.2.0.mjs'};

function createRuntimeSupervisor(node, launch=fork, onUnexpectedExit=()=>{}, onPreviewPublished=()=>{}) {
  if (!isAbsolute(node)) throw Error('ABSOLUTE_NODE_REQUIRED');
  const children=new Map();
  let state='stopped';
  let starting;
  let stopping;

  function start(environment, credentials) {
    if (starting) return starting;
    if (state==='running') return Promise.resolve(state);
    if (children.size || stopping) return Promise.resolve('busy');
    state='starting';
    starting=(async()=>{
      try {
        for (const [service,file] of Object.entries(entrypoints)) {
          if (state!=='starting') return state;
          const {SystemRoot,TEMP,TMP,LOCALAPPDATA,NULL_BRIDGE_PROFILE_ROOT}=environment;
          const env={SystemRoot,TEMP,TMP,LOCALAPPDATA,NULL_BRIDGE_PROFILE_ROOT,
            NULL_BRIDGE_GITHUB_TOKEN:credentials.github};
          if (service==='controller') env.NULL_BRIDGE_DESKTOP_REVIEW='1';
          if (credentials.openrouter) env.OPENROUTER_API_KEY=credentials.openrouter;
          const child=launch(join(__dirname,'..',file),['--start'],{
            execPath:node,execArgv:['--no-warnings'],env,windowsHide:true,
            stdio:['ignore','ignore','ignore','ipc']
          });
          const closed=new Promise(resolve=>{
            child.on('error',()=>{});
            child.once('close',(code,signal)=>{
              children.delete(service);
              resolve({code,signal});
              if (state==='running' || state==='starting') {
                const wasRunning=state==='running';
                state='failed';
                void stop();
                if (wasRunning) onUnexpectedExit(service);
              }
            });
          });
          children.set(service,{child,closed});
          const announced=new Promise(resolve=>child.once('message',resolve));
          const message=await Promise.race([announced,closed.then(()=>null),delay(65000,null,{ref:false})]);
          if (state!=='starting') return state;
          if (message?.type!=='ready' || message.service!==service) throw Error('SERVICE_NOT_READY');
          if (service==='controller') child.on('message',event=>{
            if ((state==='starting' || state==='running') && children.get(service)?.child===child &&
                event?.type==='preview-published') onPreviewPublished();
          });
        }
        return state='running';
      } catch {
        if (state==='starting') state='failed';
        await stop();
        return state;
      }
    })().finally(()=>{starting=undefined;});
    return starting;
  }

  function stop() {
    if (stopping) return stopping;
    if (!children.size) {
      if (state!=='failed') state='stopped';
      return Promise.resolve(state);
    }
    if (state!=='failed') state='stopping';
    stopping=Promise.all([...children.values()].map(({child,closed})=>{
      if (child.connected) child.send({command:'stop'},()=>{});
      return closed;
    })).then(exits=>{
      state=state==='failed'||exits.some(exit=>exit.code!==0||exit.signal)?'failed':'stopped';
      stopping=undefined;
      return state;
    });
    return stopping;
  }

  return {start,stop,get state(){return state;},get active(){return children.size>0;}};
}

module.exports={createRuntimeSupervisor};
