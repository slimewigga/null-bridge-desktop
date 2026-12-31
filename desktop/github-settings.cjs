const fs = require('node:fs');
const {basename,join} = require('node:path');
const {createHash, randomUUID} = require('node:crypto');
const {pathToFileURL} = require('node:url');
const {safeStorage} = require('electron');

const maxBytes = 65536;
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

function readConfig(file) {
  const st = fs.lstatSync(file);
  if (!st.isFile() || st.nlink !== 1 || st.size > maxBytes ||
      fs.realpathSync.native(file) !== file) throw Error('UNSAFE_CONFIG');
  const bytes = fs.readFileSync(file);
  if (bytes.length > maxBytes) throw Error('UNSAFE_CONFIG');
  return {bytes, config:JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/,''))};
}

function readGitHub(root) {
  const {config} = readConfig(join(fs.realpathSync.native(root),'bridge.config.json'));
  const {repository, allowedUsers} = config.transport ?? {};
  return {repository:typeof repository==='string'?repository:'',
    owner:typeof allowedUsers?.[0]==='string'?allowedUsers[0]:'',
    hasToken:typeof config.desktopGitHubSecret==='string' && config.desktopGitHubSecret.length>0};
}

function readOpenRouter(root) {
  const {config} = readConfig(join(fs.realpathSync.native(root),'bridge.config.json'));
  return {hasToken:typeof config.desktopOpenRouterSecret==='string' && config.desktopOpenRouterSecret.length>0};
}

function readExecutor(root) {
  const {config} = readConfig(join(fs.realpathSync.native(root),'bridge.config.json'));
  return {configured:typeof config.executor?.desktopExecutable==='string'};
}

async function saveExecutor(root, policyModule, file) {
  if (!/^[a-z]:\\/i.test(file) || basename(file)!=='opencode-cli.exe') return 'invalid';
  const entry = fs.lstatSync(file,{throwIfNoEntry:false});
  if (!entry?.isFile() || fs.realpathSync.native(file)!==file) return 'invalid';
  return updateProfileConfig(root,policyModule,['bridge.config.json'],config=>{
    config.executor = {...config.executor,desktopExecutable:file};
    config.bridge = {pollIntervalMs:15000,taskTimeoutMs:120000,...config.bridge};
    config.projects ??= {};
    config.projects.sandbox ??= {path:'./sandbox',enabled:true};
  });
}

async function encryptToken(token) {
  if (process.platform!=='win32' || !await safeStorage.isAsyncEncryptionAvailable()) return null;
  return (await safeStorage.encryptStringAsync(token)).toString('base64');
}

async function saveOpenRouter(root, policyModule, request) {
  const {token,forget}=request ?? {};
  if (typeof forget!=='boolean' || typeof token!=='string') return 'invalid';
  if (forget ? token!=='' : !/^sk-or-[\w-]{10,506}$/.test(token)) return 'invalid';
  const secret=forget?null:await encryptToken(token);
  if (!forget && !secret) return 'storage_unavailable';
  return updateProfileConfig(root,policyModule,['bridge.config.json'],config=>{
    if (forget) delete config.desktopOpenRouterSecret;
    else config.desktopOpenRouterSecret=secret;
  });
}

async function saveGitHub(root, policyModule, request) {
  const {repository, owner, token, forget} = request ?? {};
  if (typeof repository!=='string' || !/^[a-zA-Z0-9-]{1,39}\/[\w.-]{1,100}$/.test(repository) ||
      /^\.{1,2}$/.test(repository.split('/')[1]) ||
      typeof owner!=='string' || !/^[a-zA-Z0-9-]{1,39}$/.test(owner) ||
      typeof token!=='string' || (token && !/^[\w-]{16,512}$/.test(token)) ||
      typeof forget!=='boolean' || (forget && token)) return 'invalid';
  let secret;
  if (token) {
    secret = await encryptToken(token);
    if (!secret) return 'storage_unavailable';
  }
  return updateProfileConfig(root,policyModule,['bridge.config.json'],config=>{
    const previous = config.transport;
    config.transport = {...previous, repository, allowedUsers:[owner], tokenEnv:'NULL_BRIDGE_GITHUB_TOKEN'};
    if (forget || (previous?.repository!==repository || previous?.allowedUsers?.[0]!==owner)) {
      delete config.desktopGitHubSecret;
    }
    if (secret) config.desktopGitHubSecret = secret;
  });
}

async function updateProfileConfig(root, policyModule, segments, update) {
  const {acquirePolicyLock} = await import(pathToFileURL(policyModule).href);
  const canonical = fs.realpathSync.native(root);
  const release = acquirePolicyLock(canonical);
  const file = join(canonical,...segments);
  const temp = `${file}.${randomUUID()}.tmp`;
  let staged = false;
  try {
    const {bytes,config} = readConfig(file);
    if (update(config)==='invalid') return 'invalid';
    const next = Buffer.from(JSON.stringify(config,null,2)+'\n');
    if (next.length > maxBytes) return 'invalid';
    if (digest(bytes)===digest(next)) return 'saved';
    fs.writeFileSync(temp,next,{flag:'wx',flush:true});
    staged = true;
    const backup = `${file}.${randomUUID()}.bak`;
    fs.copyFileSync(file,backup,fs.constants.COPYFILE_EXCL);
    const expected = digest(bytes);
    if (digest(fs.readFileSync(backup))!==expected || digest(readConfig(file).bytes)!==expected) {
      throw Error('CONFIG_CHANGED');
    }
    fs.renameSync(temp,file);
    staged = false;
    return 'saved';
  } finally {
    try { if (staged) fs.unlinkSync(temp); } finally { release(); }
  }
}

async function saveBudget(root, policyModule, budgetModule, request) {
  const {checkProfile} = await import(pathToFileURL(budgetModule).href);
  return updateProfileConfig(root,policyModule,['dev6','budget-profile.json'],config=>{
    const {task,daily,monthly}=request ?? {};
    const next={...config,task,daily,monthly};
    try { checkProfile(next); }
    catch { return 'invalid'; }
    Object.assign(config,next);
  });
}

async function decrypt(value) {
  if (typeof value!=='string' || !value) return null;
  return (await safeStorage.decryptStringAsync(Buffer.from(value,'base64'))).result;
}

function savedConnection(root,provider) {
  const file=join(fs.realpathSync.native(root),'bridge.config.json');
  const {bytes,config}=readConfig(file);
  const secret=provider==='github'?config.desktopGitHubSecret:config.desktopOpenRouterSecret;
  return {transport:config.transport, hasToken:typeof secret==='string' && Boolean(secret),
    isCurrent:()=>readConfig(file).bytes.equals(bytes),
    token:()=>decrypt(secret)};
}

async function runtimeCredentials(root) {
  const {config}=readConfig(join(fs.realpathSync.native(root),'bridge.config.json'));
  return {github:await decrypt(config.desktopGitHubSecret),
    openrouter:await decrypt(config.desktopOpenRouterSecret)};
}

module.exports = {readGitHub, saveGitHub, readOpenRouter, saveOpenRouter, saveBudget, readExecutor, saveExecutor, runtimeCredentials,
  savedConnection};
