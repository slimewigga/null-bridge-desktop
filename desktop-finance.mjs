import { lstatSync, readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { checkProfile } from './budget-policy-dev7.mjs';
import { openRouterBudgetCents } from './dev6/openrouter-receipt.mjs';

const periods = {
  day:date=>date.getUTCDate(),
  week:date=>date.getUTCDate()-(date.getUTCDay()+6)%7,
  month:()=>1
};

function readDatabase(dir,name,read) {
  if (typeof dir!=='string'||!isAbsolute(dir)) return {state:'unavailable'};
  try {
    const file=join(dir,name);
    const entry=lstatSync(file,{throwIfNoEntry:false});
    if (!entry) return {state:'missing'};
    if (!entry.isFile()) return {state:'unavailable'};
    const db=new DatabaseSync(file,{readOnly:true});
    try { return {state:'available',...read(db)}; }
    finally { db.close(); }
  } catch { return {state:'unavailable'}; }
}

function readUsage(db,since) {
  const query=db.prepare(`WITH clean AS (
    SELECT model, CASE WHEN json_valid(details) THEN details END AS details
    FROM attempt_log WHERE started>=?
  ), usage AS (
    SELECT model, json_extract(details,'$.tokens.input') AS input,
      json_extract(details,'$.tokens.output') AS output
    FROM clean
  ) SELECT model, COUNT(*) AS attempts,
    SUM(CASE WHEN typeof(input)='integer' AND input BETWEEN 0 AND 9007199254740991 THEN input END) AS input,
    SUM(CASE WHEN typeof(output)='integer' AND output BETWEEN 0 AND 9007199254740991 THEN output END) AS output,
    COUNT(CASE WHEN typeof(input)='integer' AND input BETWEEN 0 AND 9007199254740991 THEN 1 END) AS inputSamples,
    COUNT(CASE WHEN typeof(output)='integer' AND output BETWEEN 0 AND 9007199254740991 THEN 1 END) AS outputSamples
  FROM usage GROUP BY model ORDER BY attempts DESC,model`);
  query.setReadBigInts(true);
  return {models:query.all(since).map(row=>({model:row.model,attempts:Number(row.attempts),
    input:row.input?.toString() ?? null,output:row.output?.toString() ?? null,
    inputSamples:Number(row.inputSamples),outputSamples:Number(row.outputSamples)}))};
}

function readBudget(db,profile,day,since) {
  const tables=new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(row=>row.name));
  const columns=new Set(db.prepare('PRAGMA table_info(reservations)').all().map(row=>row.name));
  const unscoped=tables.has('attempt_plans')?'NOT EXISTS (SELECT 1 FROM attempt_plans p WHERE p.id=r.id)':'1';
  const actual=columns.has('actual')?'r.actual':'NULL';
  const pending=columns.has('project')?"(r.status='uncertain' OR (r.status='reserved' AND r.project IS NOT NULL))":
    "r.status='uncertain'";
  const query=db.prepare(`SELECT
    SUM(CASE WHEN (? IS NULL OR r.day>=?) AND r.status='settled' THEN ${actual} END) AS confirmed,
    COALESCE(SUM(CASE WHEN r.status<>'settled' THEN r.amount END),0) AS reserved,
    COALESCE(SUM(CASE WHEN r.day=? OR ${pending} THEN COALESCE(${actual},r.amount) END),0) AS today,
    COALESCE(SUM(CASE WHEN r.month=? OR ${pending} THEN COALESCE(${actual},r.amount) END),0) AS month
    FROM reservations r WHERE ${unscoped}`);
  query.setReadBigInts(true);
  const row=query.get(since,since,day,day.slice(0,7));
  const scoped=tables.has('attempt_plans')&&!!db.prepare('SELECT 1 FROM attempt_plans LIMIT 1').get();
  const currency=tables.has('budget_currency')
    ? db.prepare('SELECT currency,unit FROM budget_currency WHERE singleton=1').get()
    : null;
  const rubLedger=currency?.currency==='RUB' && currency.unit==='kopeck';
  const left=(limit,used)=>(used<BigInt(limit)?BigInt(limit)-used:0n).toString();
  const rub={confirmed:rubLedger ? row.confirmed?.toString() ?? null : null,
    reserved:rubLedger ? row.reserved.toString() : null,task:profile.task,
    daily:profile.daily,monthly:profile.monthly,dailyLeft:!rubLedger||scoped?null:left(profile.daily,row.today),
    monthlyLeft:!rubLedger||scoped?null:left(profile.monthly,row.month),paidExecution:false};

  if (!tables.has('openrouter_generations') ||
      !db.prepare('PRAGMA table_info(openrouter_generations)').all().some(row=>row.name==='reported_usd'))
    return {rub,usd:{rows:[],truncated:false}};
  const receipts=db.prepare(`SELECT g.model,g.reported_usd AS amount,a.actual AS budgetCents
    FROM openrouter_generations g JOIN attempt_receipts a ON a.id=g.job AND a.number=g.number
    JOIN reservations r ON r.id=g.job WHERE g.reported_usd IS NOT NULL AND (? IS NULL OR r.day>=?)
    ORDER BY r.day DESC,g.rowid DESC LIMIT 21`).all(since,since);
  if (receipts.some(row=>!Number.isSafeInteger(row.budgetCents)||
      openRouterBudgetCents(row.amount)!==row.budgetCents)) throw Error('INVALID_RECEIPT');
  return {rub,usd:{rows:receipts.slice(0,20),truncated:receipts.length>20}};
}

export function readDesktopFinance(root,dataDirectory,range='day',now=new Date()) {
  if (range!=='all'&&!Object.hasOwn(periods,range)) throw Error('INVALID_FINANCE_PERIOD');
  const day=now.toISOString().slice(0,10);
  const since=range==='all'?null:new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth(),periods[range](now)));
  return {
    usage:readDatabase(dataDirectory,'state.sqlite',db=>readUsage(db,since?.getTime() ?? 0)),
    budget:readDatabase(dataDirectory,'budget-v0.2.sqlite',db=>{
      const profile=checkProfile(JSON.parse(readFileSync(join(root,'dev6','budget-profile.json'),'utf8').replace(/^\uFEFF/,'')));
      return readBudget(db,profile,day,since?.toISOString().slice(0,10) ?? null);
    })
  };
}
