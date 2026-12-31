const { fork } = require('node:child_process');
const { isAbsolute, join } = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

const script = join(__dirname, '..', 'worker-v0.2.0.mjs');

function createOfflineWorkerSupervisor(node = process.execPath) {
  if (!isAbsolute(node)) throw Error('ABSOLUTE_NODE_REQUIRED');
  let active;

  function start() {
    if (active) return active.ready;
    const { SystemRoot, TEMP, TMP } = process.env;
    const child = fork(script,['--offline-supervised'],{
      execPath:node, execArgv:['--no-warnings'], windowsHide:true,
      env:{SystemRoot,TEMP,TMP}, stdio:['ignore','ignore','ignore','ipc']
    });
    const current = {child};
    active = current;
    child.on('error',()=>{});
    current.closed = new Promise(resolve=>child.once('close',(code,signal)=>{
      if (active===current) active=undefined;
      resolve({code,signal});
    }));
    const announced = new Promise(resolve=>child.once('message',resolve));
    current.ready = Promise.race([
      announced,
      current.closed.then(()=>null),
      delay(8000,null,{ref:false})
    ]).then(async message=>{
      if (message?.type==='ready' && message.mode==='offline' &&
          typeof message.dataDir==='string' && isAbsolute(message.dataDir)) return message;
      await stopChild(current);
      throw Error('OFFLINE_WORKER_NOT_READY');
    });
    return current.ready;
  }

  function stopChild(current) {
    if (current.stopping) return current.stopping;
    current.stopping = (async()=>{
      if (current.child.connected) current.child.send({command:'stop'},()=>{});
      const exit = await Promise.race([current.closed,delay(4000,null,{ref:false})]);
      if (exit) return exit;
      current.child.kill();
      const forcedExit = await Promise.race([current.closed,delay(4000,null,{ref:false})]);
      if (!forcedExit) throw Error('OFFLINE_WORKER_STOP_TIMEOUT');
      return forcedExit;
    })();
    return current.stopping;
  }

  return {start, stop:()=>active ? stopChild(active) : Promise.resolve(null)};
}

module.exports = { createOfflineWorkerSupervisor };
