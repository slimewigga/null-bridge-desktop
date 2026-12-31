import { closeSync, fstatSync, lstatSync, openSync, readSync } from 'node:fs';
import { join } from 'node:path';

const codes=new Set(['started','executed','failed','review_required','closed_failed','completed','processing_error']);
const limit=128*1024;

export function readDesktopLogs(root) {
  const file=join(root,'jobs.jsonl');
  try {
    const listed=lstatSync(file);
    if(!listed.isFile()) return {state:'unavailable'};
    const fd=openSync(file,'r');
    try {
      const current=fstatSync(fd);
      if(!current.isFile()||current.dev!==listed.dev||current.ino!==listed.ino) return {state:'unavailable'};
      const start=Math.max(0,current.size-limit);
      const bytes=Buffer.alloc(current.size-start);
      const size=readSync(fd,bytes,0,bytes.length,start);
      const lines=bytes.subarray(0,size).toString('utf8').split('\n');
      // Ignore the truncated first record and any append still in progress.
      if(start>0)lines.shift();
      lines.pop();
      const rows=[];
      for(const line of lines.reverse()) {
        if(rows.length===100) break;
        let record;
        try { record=JSON.parse(line); } catch { continue; }
        if(!codes.has(record?.status)||!Number.isSafeInteger(record.issue)||record.issue<1||
          typeof record.time!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(record.time)||
          !Number.isFinite(Date.parse(record.time))) continue;
        rows.push({time:record.time,issue:record.issue,status:record.status});
      }
      return {state:'available',rows};
    } finally { closeSync(fd); }
  } catch(error) {
    return {state:error.code==='ENOENT'?'missing':'unavailable'};
  }
}
