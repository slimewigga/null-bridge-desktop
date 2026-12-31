import {readFileSync as read} from 'node:fs'
import {join,isAbsolute} from 'node:path'
import {fileURLToPath} from 'node:url'
import {spawnSync} from 'node:child_process'
import {catalog} from './cache.mjs'
import {compare} from './sync.mjs'
import {openHealth} from './health-db.mjs'
import isolate from './isolate.cjs'
import {probeOne} from './probe.mjs'
import {resolveProjectDir} from './project-paths.mjs'

const root=process.cwd()

const text=p=>read(p,'utf8')
  .replace(/^\uFEFF/,'').trim()

const config=JSON.parse(
  text('bridge.config.json')
)

const dir=join(
  process.env.LOCALAPPDATA,
  'NULL-Bridge'
)

const model='openrouter/openrouter/free'

const oc=config.executor?.desktopExecutable??text('opencode-path.txt')

if(!isAbsolute(oc)||!oc.endsWith('opencode-cli.exe'))
  throw Error('CLI_PATH')

if(!config.routing.tiers.free.includes(model))
  throw Error('NOT_ALLOWED')

function cli(args){
  const cwd=resolveProjectDir(
    root,config,'sandbox'
  )

  if(cwd!==join(root,'sandbox'))
    throw Error('BAD_DIR')

  const a=JSON.parse(
    text(join(cwd,'opencode.json'))
  ).agent?.['bridge-text']

  if(
    a?.mode!=='primary'||
    JSON.stringify(a.permission)!=='{"*":"deny"}'||
    a.tools
  ) throw Error('AGENT_CONFIG')

  const env={...process.env}

  for(const key of Object.keys(env)){
    if([
      config.transport?.tokenEnv,
      'GH_TOKEN',
      'GITHUB_TOKEN',
      'NODE_OPTIONS',
      'NULL_BRIDGE_GITHUB_TOKEN',
      'NB_DIAG_TOKEN'
    ].some(k=>k?.toUpperCase()===key.toUpperCase()))
      delete env[key]
  }

  const p=spawnSync(process.execPath,[fileURLToPath(new URL('./isolate.cjs',import.meta.url)),oc,...args],{
    cwd,
    env,
    encoding:'utf8',
    timeout:args[0]==='models'?isolate.sandboxDeadlineMs:isolate.completionDeadlineMs,
    maxBuffer:2000000,
    windowsHide:true,
    stdio:['ignore','pipe','pipe']
  })

  if(p.error?.code==='ETIMEDOUT') throw Error('PROBE_TIMEOUT')
  if(p.error||p.status===null) throw Error('PROBE_PROCESS_FAILED')
  if(p.status!==0) {
    const code=p.stderr?.trim().split(/\r?\n/).at(-1)
    const known=['HOST_KEY_MISSING','ROUTE_BLOCKED','GUEST_FAILED','WSB_TIMEOUT','WSB_EXIT_TIMEOUT','WSB_EXIT_FAILED','WSB_LAUNCH_FAILED','BROKER_FAILED']
    throw Error(known.includes(code)?code:'PROBE_EXIT_FAILED')
  }

  return {
    stdout:p.stdout,
    exitCode:p.status
  }
}

const {rows}=await catalog(dir)

const list=cli(['models'])

if(list.exitCode!==0)
  throw Error('DISCOVERY_FAILED')

const {free}=compare(rows,list.stdout)

if(!free.some(r=>
  r.model===model&&r.listed&&!r.alias
)) throw Error('NOT_LISTED_FREE')

const db=openHealth(
  join(dir,'health.sqlite')
)

try{
  const result=await probeOne(
    db,
    free,
    [model],
    m=>{
      if(m!==model)
        throw Error('MODEL_MISMATCH')

      return cli([
        'run',
        '--standalone',
        '--agent','bridge-text',
        '--model',m,
        '--format','json',
        'Reply only with NULL_BRIDGE_HEALTH_OK.'
      ])
    }
  )

  if(process.argv[2]==='--json') {
    const saved=db.get(model)
    console.log(JSON.stringify({status:result.status,
      ready:saved?.status==='OK' && saved.until_ms>Date.now()}))
  } else console.log(result,db.get(model))

}finally{
  db.close()
}
