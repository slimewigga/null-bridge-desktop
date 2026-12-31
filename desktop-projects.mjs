import { list, select, snapshot } from './project-registry-dev20.mjs';
import { remoteProjects } from './remote-access-dev235.mjs';

function readinessError(error) {
  if (error?.code === 'ENOENT') return 'missing';
  if (['FILE_LIMIT','TOTAL_LIMIT','SNAPSHOT_LIMIT'].includes(error?.message)) return 'size';
  if (['INVALID_TEXT','SENSITIVE_TEXT'].includes(error?.message) ||
      error?.code === 'ERR_ENCODING_INVALID_ENCODED_DATA') return 'content';
  if (['UNSAFE_FILE','UNSAFE_DIRECTORY','FILE_CHANGED'].includes(error?.message)) return 'unsafe';
  return 'unknown';
}

export function readDesktopProjects(root) {
  const registered = list(root);
  let grants;
  try { grants = new Map(remoteProjects(root).map(project=>[project.id,project])); }
  catch { grants = null; }
  const rows = registered.map(({id,enabled})=>{
    let files = null;
    let readiness = 'disabled';
    let readinessReason = null;
    if (enabled) {
      readiness = 'unavailable';
      try {
        const {p} = select(root,id);
        files = {read:p.readable.length,write:p.writable.length};
        snapshot(root,id);
        readiness = 'ready';
      } catch (error) {
        readinessReason = readinessError(error);
      }
    }
    const grant = grants?.get(id);
    let remote = 'unknown';
    if (grants) remote = !grant ? 'none' : enabled && grant.enabled && files ? 'active' : 'inactive';
    return {id,enabled,files,readiness,readinessReason,remote};
  });
  return {version:1, source:'local-registry', rows};
}
