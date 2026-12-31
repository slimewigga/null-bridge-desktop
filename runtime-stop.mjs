import { setTimeout as delay } from 'node:timers/promises';

export function listenForRuntimeStop() {
  const stop = new AbortController();
  const supervised = typeof process.send === 'function';
  const requestStop = () => stop.abort();
  const onMessage = message => {
    if (message?.command === 'stop') requestStop();
  };
  if (supervised) {
    process.on('message', onMessage);
    process.once('disconnect', requestStop);
    if (!process.connected) requestStop();
  }
  return {
    get requested() { return stop.signal.aborted; },
    ready(service) {
      if (!supervised || stop.signal.aborted) return;
      process.send({type:'ready',service}, error => {
        if (error) requestStop();
      });
    },
    previewPublished() {
      if (supervised && process.connected && !stop.signal.aborted) {
        process.send({type:'preview-published'},()=>{});
      }
    },
    async wait(ms) {
      if (stop.signal.aborted) return;
      try { await delay(ms, undefined, {signal:stop.signal}); }
      catch (error) { if (error.name !== 'AbortError') throw error; }
    },
    dispose() {
      process.off('message', onMessage);
      process.off('disconnect', requestStop);
      if (supervised && process.connected) process.disconnect();
    }
  };
}
