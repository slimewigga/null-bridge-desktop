import { lstatSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { load, previewDraft } from './draft-dev20.mjs';
import { grantGeneration } from './remote-access-dev235.mjs';
import { hash, normalizePlan, uuid } from './protocol-dev22.mjs';
import { openRouterBudgetCents } from './dev6/openrouter-receipt.mjs';
import { checkRestoration } from './apply-dev20.mjs';

const stages = [
  'sending','submitted','previewed','applying','restoring','review_required','rejected','no_changes','applied','restored'
];

function readTaskDatabase(dataDirectory, read, source = 'controller-dev22.sqlite') {
  if (typeof dataDirectory !== 'string' || !isAbsolute(dataDirectory))
    return {source, state:'unavailable'};
  try {
    const file = join(dataDirectory,source);
    const stats = lstatSync(file,{throwIfNoEntry:false});
    if (!stats) return {source,state:'missing'};
    if (!stats.isFile()) return {source,state:'unavailable'};
    const db = new DatabaseSync(file,{readOnly:true});
    try {
      return {source,state:'available', ...read(db)};
    } finally { db.close(); }
  } catch {
    return {source,state:'unavailable'};
  }
}

function readQueue(dataDirectory) {
  return readTaskDatabase(dataDirectory, db=>{
    const observed = new Map(db.prepare('SELECT stage, COUNT(*) AS count FROM tasks GROUP BY stage')
      .all().map(row=>[row.stage,row.count]));
    const counts = Object.fromEntries(stages.map(stage=>[stage,observed.get(stage) ?? 0]));
    const other = [...observed].reduce((count,[stage,value])=>
      stages.includes(stage) ? count : count+value,0);
    return {counts,other};
  });
}

export function readDesktopTasks(dataDirectory,project,repository) {
  return readTaskDatabase(dataDirectory, db=>{
    if (project!==undefined && (typeof project!=='string' || !/^[a-z0-9_-]{1,48}$/.test(project)))
      throw Error('INVALID_PROJECT');
    const filter=project===undefined?'':' WHERE project=?';
    const tasks=db.prepare('SELECT id,project,file,stage,number,issueId FROM tasks'+filter+
      ' ORDER BY rowid DESC LIMIT 101').all(...(project===undefined?[]:[project]));
    const rows = tasks.slice(0,100);
    const jobs = [...new Set(rows.map(task=>task.issueId).filter(id=>Number.isSafeInteger(id) && id>0))];
    const byJob = new Map();
    if (jobs.length) {
      const journal = readTaskDatabase(dataDirectory, worker=>{
        const placeholders = jobs.map(()=>'?').join(',');
        const entries = worker.prepare(`SELECT job,n,model,started,status,
          CASE WHEN length(details)<=8192 THEN details END AS details
          FROM attempt_log WHERE job IN (${placeholders}) AND n BETWEEN 1 AND 3 ORDER BY job,n`).all(...jobs);
        return {entries};
      },'state.sqlite');
      if (journal.state==='available') {
        for (const id of jobs) byJob.set(id,[]);
        const count=value=>Number.isSafeInteger(value) && value>=0?value:null;
        for (const entry of journal.entries) {
          let details;
          try { details=JSON.parse(entry.details); } catch { /* Older records may lack telemetry. */ }
          byJob.get(entry.job).push({number:entry.n,model:entry.model,status:entry.status,
            started:count(entry.started),durationMs:count(details?.durationMs),
            input:count(details?.tokens?.input),output:count(details?.tokens?.output)});
        }
      }
    }
    if (jobs.length && typeof repository==='string' && /^[a-zA-Z0-9-]{1,39}\/[\w.-]{1,100}$/.test(repository)) {
      const ledger=readTaskDatabase(dataDirectory, budget=>{
        const columns=new Set(budget.prepare('PRAGMA table_info(openrouter_generations)').all().map(row=>row.name));
        if (!columns.has('reported_usd')) return {receipts:[]};
        const keys=jobs.map(id=>repository+':'+id);
        const placeholders=keys.map(()=>'?').join(',');
        const receipts=budget.prepare(`SELECT g.job,g.number,g.model,g.reported_usd,a.actual
          FROM openrouter_generations g JOIN attempt_receipts a ON a.id=g.job AND a.number=g.number
          WHERE g.job IN (${placeholders}) AND g.reported_usd IS NOT NULL AND a.actual IS NOT NULL`).all(...keys);
        return {receipts};
      },'budget-v0.2.sqlite');
      if (ledger.state==='available') {
        const jobByKey=new Map(jobs.map(id=>[repository+':'+id,id]));
        for (const receipt of ledger.receipts) {
          const attempt=byJob.get(jobByKey.get(receipt.job))?.find(row=>row.number===receipt.number);
          if (attempt && attempt.model===receipt.model &&
              Number.isSafeInteger(receipt.actual) && openRouterBudgetCents(receipt.reported_usd)===receipt.actual) {
            attempt.costUsd=receipt.reported_usd;
          }
        }
      }
    }
    return {truncated:tasks.length>100,rows:rows.map(({issueId,...task})=>({
      ...task,stage:stages.includes(task.stage)?task.stage:'unknown',attempts:byJob.get(issueId)??null
    }))};
  });
}

export function readSubmittedTask(dataDirectory,id) {
  if (!uuid(id)) return null;
  return readTaskDatabase(dataDirectory, db=>({task:db.prepare(
    "SELECT id,project,file,digest FROM tasks WHERE id=? AND stage='submitted'"
  ).get(id)})).task ?? null;
}

export function readDesktopPreview(root, dataDirectory, id) {
  if (!uuid(id)) return {state:'unavailable'};
  const {preview} = readTaskDatabase(dataDirectory, db=>{
    const task = db.prepare(`SELECT t.*, (
      SELECT c.result FROM controls c WHERE c.stage IN ('published','closed')
      AND CASE WHEN json_valid(c.result) AND length(c.result)<=131072
        THEN json_extract(c.result,'$.id')=t.id AND json_extract(c.result,'$.approval')=t.approval END
      ORDER BY c.rowid DESC LIMIT 1
    ) AS published FROM tasks t WHERE t.id=? AND t.stage='previewed'`).get(id);
    if (!task?.published) return {preview:{state:'unavailable'}};
    try {
      if (hash(task.published)!==task.planHash) return {preview:{state:'stale'}};
      const saved = JSON.parse(task.published);
      if (saved.status!=='AWAITING_APPROVAL' || saved.approval!==task.approval ||
          grantGeneration(root,task.project,task.file)!==task.generation ||
          load(root,id).digest!==task.digest) return {preview:{state:'stale'}};
      const current = previewDraft(root,id,JSON.stringify({text:saved.after.text}));
      const verified = normalizePlan({...current,status:'awaiting_approval',
        issueId:task.issueId,number:task.number},task);
      if (hash(JSON.stringify(verified))!==task.planHash) return {preview:{state:'stale'}};
      return {preview:{state:'available', version:task.planHash, project:task.project, file:task.file,
        before:verified.before.text, after:verified.after.text}};
    } catch { return {preview:{state:'stale'}}; }
  });
  return preview ?? {state:'unavailable'};
}

export function readDesktopRestoration(root,dataDirectory,id) {
  if (!uuid(id)) return null;
  const {restoration} = readTaskDatabase(dataDirectory,db=>{
    const task=db.prepare(`SELECT project,file,planHash FROM tasks WHERE id=? AND stage='applied'`).get(id);
    if (!task) return {};
    const candidate=checkRestoration(root,id);
    if (candidate.project!==task.project||candidate.file!==task.file) return {};
    return {restoration:{...candidate,version:task.planHash}};
  });
  return restoration ?? null;
}

export function readDesktopStatus(dataDirectory, workerCount, controllerCount) {
  const count = value=>Number.isSafeInteger(value) && value>=0 ? value : null;
  return {
    version:1,
    processes:{source:'win32-process-observation',workerCandidates:count(workerCount),
      controllerCandidates:count(controllerCount)},
    queue:readQueue(dataDirectory)
  };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href===import.meta.url) {
  const directory=process.env.LOCALAPPDATA;
  const [worker,controller]=process.argv.slice(2);
  const decode=value=>/^\d+$/.test(value ?? '') ? Number(value) : null;
  console.log(JSON.stringify(readDesktopStatus(directory && join(directory,'NULL-Bridge'),
    decode(worker),decode(controller))));
}
