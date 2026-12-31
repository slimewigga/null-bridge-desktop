import {createHash} from 'node:crypto';

export const uuid = s => typeof s === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(s);
export const hex = s => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s);
export const positive = n => Number.isSafeInteger(n) && n > 0;
export const hash = s => createHash('sha256').update(s).digest('hex');
export const check = (v,code) => {if(!v) throw Error(code);};
export const allowed = (project,file) =>
  typeof project==='string' &&
  /^[a-z0-9_-]{1,48}$/.test(project) &&
  project!=='demo' &&
  project!=='prototype' &&
  !Object.hasOwn(Object.prototype,project) &&
  typeof file==='string' &&
  file.length<=240 &&
  file.split('/').every(part=>
    /^[a-z0-9_-]+(?:\.[a-z0-9_-]+)*$/i.test(part));
export const titleFor = id => 'NULL Bridge Control '+id;

const fields = Object.freeze({
  STATUS:[], PROJECTS:[], TASK:['project','file','task'],
  PREVIEW:['id'], APPROVE:['id','approval'], REJECT:['id']
});
export function parseIssue(issue,owner,repositoryUrl,after=0) {
  if(!issue || issue.pull_request || issue.state!=='open' ||
    issue.user?.login!==owner || issue.repository_url!==repositoryUrl ||
    !positive(issue.id) || !positive(issue.number)) return null;
  const id=typeof issue.title==='string' && issue.title.startsWith('NULL Bridge Control ')
    ? issue.title.slice('NULL Bridge Control '.length) : null;
  if(!uuid(id) || issue.title!==titleFor(id)) return null;
  if(!Number.isFinite(Date.parse(issue.created_at)) || Date.parse(issue.created_at)<=after) return null;
  const raw=issue.body;
  check(typeof raw==='string' && Buffer.byteLength(raw)<=4096,'INVALID_BODY');
  let c;
  try {c=JSON.parse(raw);} catch {throw Error('INVALID_JSON');}
  check(c && typeof c==='object' && !Array.isArray(c) &&
    c.version===22 && typeof c.command==='string' && Object.hasOwn(fields,c.command),'INVALID_COMMAND');
  const keys=['version','command',...fields[c.command]];
  check(Object.keys(c).length===keys.length && keys.every(k=>Object.hasOwn(c,k)) &&
    raw.replace(/"(?:\\.|[^"\\])*"/g,'').split(':').length-1===keys.length,'INVALID_FIELDS');
  if(c.command==='TASK') {
    check(allowed(c.project,c.file),'PROJECT_NOT_ALLOWED');
    check(typeof c.task==='string' && c.task.trim() && c.task.isWellFormed() &&
      c.task.length<=800 && !/[\x00-\x1f\x7f-\x9f]/.test(c.task),'INVALID_TASK');
  }
  if(Object.hasOwn(c,'id')) check(uuid(c.id),'INVALID_ID');
  if(c.command==='APPROVE') check(hex(c.approval),'INVALID_APPROVAL');
  return {requestId:id,issueId:issue.id,number:issue.number,digest:hash(raw),command:c};
}
export function normalizePlan(plan,task) {
  check(plan?.status==='awaiting_approval' && plan.issueId===task.issueId &&
    plan.number===task.number && plan.project===task.project &&
    allowed(task.project,task.file) && hex(plan.approval),'INVALID_PREVIEW');
  for(const f of [plan.before,plan.after]) {
    check(f?.file===task.file && hex(f.sha256) && typeof f.text==='string' &&
      f.text.isWellFormed() && Buffer.byteLength(f.text)<=16384 &&
      hash(f.text)===f.sha256,'INVALID_PREVIEW');
  }
  check(Buffer.byteLength(plan.after.text)<=4096,'INVALID_PREVIEW');
  const before={file:plan.before.file,sha256:plan.before.sha256,text:plan.before.text};
  const after={file:plan.after.file,sha256:plan.after.sha256,text:plan.after.text};
  return {status:before.sha256===after.sha256?'NO_CHANGES':'AWAITING_APPROVAL',
    id:task.id,issueId:task.issueId,number:task.number,project:task.project,
    approval:plan.approval,before,after};
}
export function publicError(e) {
  const code=e?.message;
  return typeof code==='string' && /^[A-Z][A-Z_0-9]{1,79}$/.test(code)?code:'OPERATION_FAILED';
}
