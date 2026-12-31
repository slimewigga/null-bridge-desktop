import {DatabaseSync} from 'node:sqlite';
import {check} from './protocol-dev22.mjs';

export function openState(file,identity,now=Date.now()) {
  const db=new DatabaseSync(file);
  try {
    db.exec(`PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY,value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS controls(issueId INTEGER PRIMARY KEY,requestId TEXT UNIQUE NOT NULL,
        number INTEGER NOT NULL,digest TEXT NOT NULL,stage TEXT NOT NULL,result TEXT);
      CREATE TABLE IF NOT EXISTS tasks(id TEXT PRIMARY KEY,project TEXT NOT NULL,file TEXT NOT NULL,
        digest TEXT NOT NULL,stage TEXT NOT NULL,issueId INTEGER,number INTEGER,planHash TEXT,approval TEXT);
    `);
    const columns=db.prepare(
      'PRAGMA table_info(tasks)'
    ).all();

    if(!columns.some(c=>c.name==='generation')){
      db.exec('ALTER TABLE tasks ADD COLUMN generation TEXT');
    }

    if(!columns.some(c=>c.name==='resolution')){
      db.exec('ALTER TABLE tasks ADD COLUMN resolution TEXT');
    }
    db.prepare("INSERT OR IGNORE INTO meta VALUES('identity',?)").run(JSON.stringify(identity));
    db.prepare("INSERT OR IGNORE INTO meta VALUES('after',?)").run(String(Math.floor(now/1000)*1000));
    const meta=k=>db.prepare('SELECT value FROM meta WHERE key=?').get(k)?.value;
    check(meta('identity')===JSON.stringify(identity),'STATE_IDENTITY_MISMATCH');
    const after=Number(meta('after'));
    check(Number.isSafeInteger(after)&&after>=0&&after<=now,'INVALID_STATE_EPOCH');
    const control=id=>db.prepare('SELECT * FROM controls WHERE issueId=?').get(id);
    const task=id=>db.prepare('SELECT * FROM tasks WHERE id=?').get(id);
    function changeTask(id,from,to,data={}) {
      const row=task(id);
      check(row?.stage===from,'TASK_STATE_CONFLICT');
      const v={...row,...data};
      check(db.prepare(`UPDATE tasks SET stage=?,issueId=?,number=?,planHash=?,approval=?
        WHERE id=? AND stage=?`).run(to,v.issueId,v.number,v.planHash,v.approval,id,from).changes===1,'TASK_STATE_CONFLICT');
      return task(id);
    }
    function finish(id,value) {
      check(db.prepare("UPDATE controls SET stage='ready',result=? WHERE issueId=? AND stage='running'")
        .run(JSON.stringify(value),id).changes===1,'CONTROL_STATE_CONFLICT');
    }
    return {
      after,control,task,changeTask,finish,
      rejectUnsent(id,digest,generation) {
        const updated=db.prepare(`UPDATE tasks SET stage='rejected',resolution=?
          WHERE id=? AND stage='review_required' AND digest=? AND generation=?
          AND issueId IS NULL AND number IS NULL AND planHash IS NULL AND approval IS NULL`)
          .run(JSON.stringify({reason:'VERIFIED_UNSENT',time:new Date().toISOString()}),id,digest,generation);
        check(updated.changes===1,'TASK_STATE_CONFLICT');
      },
      previewPublished(p) {
        return !!db.prepare("SELECT 1 FROM controls WHERE result=? AND stage IN ('published','closed') LIMIT 1").get(JSON.stringify(p));
      },
      claim(c) {
        const row=control(c.issueId);
        if(row) {
          check(row.requestId===c.requestId && row.digest===c.digest && row.number===c.number,'CONTROL_CHANGED');
          return false;
        }
        check(!db.prepare('SELECT 1 FROM controls WHERE requestId=?').get(c.requestId),'DUPLICATE_REQUEST');
        db.prepare("INSERT INTO controls VALUES(?,?,?,?,'running',NULL)").run(c.issueId,c.requestId,c.number,c.digest);
        return true;
      },
      transition(id,from,to) {
        check(db.prepare('UPDATE controls SET stage=? WHERE issueId=? AND stage=?').run(to,id,from).changes===1,'CONTROL_STATE_CONFLICT');
      },
      recover() {
        db.exec('BEGIN IMMEDIATE');
        try {
          db.exec("UPDATE tasks SET stage='review_required' WHERE stage IN ('sending','applying','restoring')");
          db.prepare("UPDATE controls SET stage='ready',result=? WHERE stage='running'")
            .run(JSON.stringify({status:'REVIEW_REQUIRED',reason:'INTERRUPTED_CONTROL'}));
          db.exec('COMMIT');
        } catch(e) {db.exec('ROLLBACK');throw e;}
      },
      createTask(d) {
        check(!this.active(),'ACTIVE_TASK_EXISTS');
        db.prepare(
          "INSERT INTO tasks(id,project,file,digest,stage,generation) VALUES(?,?,?,?,'sending',?)"
        ).run(d.id,d.project,d.file,d.digest,d.generation??null);
      },
      active() {
        return db.prepare("SELECT id,project,file,stage,issueId,number FROM tasks WHERE stage IN ('sending','submitted','previewed','applying','restoring','review_required') LIMIT 1").get()??null;
      },
      status() {
        return {active:this.active(),tasks:db.prepare('SELECT stage,COUNT(*) AS count FROM tasks GROUP BY stage').all()};
      },
      close(){db.close();}
    };
  } catch(e) {db.close();throw e;}
}
