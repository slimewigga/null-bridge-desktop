import { lstatSync, readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { parseCatalog } from './catalog.mjs';
import { CATALOG_TTL_MS } from './cache.mjs';
import { normalizePricing } from './dev6/pricing.mjs';
import { checkProfile } from './budget-policy-dev7.mjs';
import isolate from './isolate.cjs';

function readJson(file,limit) {
  const stat=lstatSync(file);
  if (!stat.isFile() || stat.size>limit) throw Error('MODEL_SOURCE_UNAVAILABLE');
  return JSON.parse(readFileSync(file,'utf8').replace(/^\uFEFF/,''));
}

function readCatalog(dir, now) {
  try {
    const saved=readJson(join(dir,'openrouter-v1.json'),8*1024*1024);
    if (!Number.isSafeInteger(saved.time)||saved.time<0||saved.time>now) throw Error('CATALOG_TIMESTAMP');
    return {state:now-saved.time<CATALOG_TTL_MS?'fresh':'stale', time:saved.time,
      entries:new Map(parseCatalog(saved.payload).map(row=>[row.model,row]))};
  } catch(error) {
    return {state:error.code==='ENOENT'?'missing':'unavailable',time:null,entries:new Map()};
  }
}

function readHealth(dir,models,now) {
  const values=new Map();
  try {
    const file=join(dir,'health.sqlite');
    if (!lstatSync(file).isFile()) return values;
    const db=new DatabaseSync(file,{readOnly:true});
    try {
      const read=db.prepare('SELECT status,until_ms FROM probes WHERE model=?');
      for (const model of models) {
        const row=read.get(model);
        if (!row || !Number.isSafeInteger(row.until_ms)) continue;
        values.set(model,row.until_ms<=now?'expired':row.status==='OK'?'ok':
          row.status==='RUNNING'?'running':'failed');
      }
    } finally { db.close(); }
  } catch { return new Map(); }
  return values;
}

export function readDesktopModels(root,dataDirectory,now=Date.now()) {
  const config=readJson(join(root,'bridge.config.json'),65536);
  const profile=checkProfile(readJson(join(root,'dev6','budget-profile.json'),65536));
  const tiers=config.routing?.tiers;
  const models=new Map();
  for (const tier of ['free','eco','pro']) {
    if (!Array.isArray(tiers?.[tier]) || tiers[tier].length>100) throw Error('INVALID_MODEL_CONFIGURATION');
    for (const id of tiers[tier]) {
      if (typeof id!=='string'|| !/^[\w.-]+\/[\w./:-]+$/.test(id)||id.length>120||models.has(id))
        throw Error('INVALID_MODEL_CONFIGURATION');
      models.set(id,tier);
    }
  }
  const dir=typeof dataDirectory==='string'&&isAbsolute(dataDirectory)?dataDirectory:null;
  const catalog=dir?readCatalog(dir,now):{state:'unavailable',time:null,entries:new Map()};
  const health=dir?readHealth(dir,models.keys(),now):new Map();
  return {
    paidExecution:profile.paidExecutionEnabled,
    catalog:{state:catalog.state,time:catalog.time},
    rows:[...models].map(([id,tier])=>{
      const cached=catalog.entries.get(id);
      const prices=normalizePricing(cached);
      const comparable=prices.status==='known'&&!prices.extraFees.length&&
        Number.isFinite(prices.inputPerMillion)&&Number.isFinite(prices.outputPerMillion);
      return {id,tier,brokerSupported:id===isolate.brokerModel,
        health:health.get(id)??'unknown', catalogPrice:cached?.price??'unknown',
        inputUsd:comparable?prices.inputPerMillion:null,outputUsd:comparable?prices.outputPerMillion:null,
        context:cached?.context??null};
    })
  };
}
