const { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, session, shell, Tray } = require('electron');
const { execFile, fork } = require('node:child_process');
const { promisify } = require('node:util');
const { mkdir, writeFile, readFile, realpath, stat } = require('node:fs/promises');
const { mkdtempSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { isAbsolute, join } = require('node:path');
const { pathToFileURL } = require('node:url');
const { setTimeout: delay } = require('node:timers/promises');
const { randomUUID } = require('node:crypto');

const run = promisify(execFile);
const smoke = process.argv.includes('--smoke');
if (smoke) {
  const smokeDirectory=mkdtempSync(join(tmpdir(),'null-bridge-desktop-smoke-'));
  app.setPath('userData',smokeDirectory);
  app.setPath('sessionData',smokeDirectory);
}
const demo = app.getName() === 'null-bridge-demo';
const development = app.getName() === 'null-bridge-development';
const msixVersion=development?require('./package.json').msixVersion:undefined;
const windowsStartupTask=process.platform==='win32' && Boolean(msixVersion) &&
  require('./package.json').windowsStartupTask===true;
const localPreview = development || app.getName() === 'null-bridge-local-preview';
const page = join(__dirname, 'index.html');
const root = join(__dirname, '..');
const bundledNode = join(root,'runtime','node.exe');
const profileRoot = ()=>localPreview?join(app.getPath('userData'),'bridge'):root;
const profileStorage = ()=>join(profileRoot(),'local');
const dataDirectory = ()=>development?join(profileStorage(),'NULL-Bridge'):localPreview?profileRoot():
  process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA,'NULL-Bridge');
const smokeGitHubToken='synthetic_desktop_smoke_token';
const smokeProviderKey='sk-or-synthetic_desktop_smoke_key';
let smokeWorker;
const smokeNotifications=[];
let notifyTray;
const runtime=development?require('./runtime-supervisor.cjs').createRuntimeSupervisor(bundledNode,
  smoke?(file,args,options)=>{
    const child=fork(file,args,{
      ...options,execArgv:[...options.execArgv,'--require',join(profileRoot(),'mock-github.cjs')]
    });
    if (file.endsWith('worker-v0.2.0.mjs')) smokeWorker=child;
    return child;
  }:undefined,service=>notifyTray?.(service),()=>notifyTray?.('preview')):null;
let smokeQueueConfirmation=0;
let smokeConnectionConfirmation=0;
let smokeConnectionFetch;
let checkingConnection=false;
let smokeHealthProbe;
let authorizingRuntime=false;
let quitting=false;
const runtimeState=()=>authorizingRuntime && !runtime?.active?'starting':runtime?.state??'unavailable';
const confirmation = {
  ru:{title:'Применить изменения?', cancel:'Отмена', apply:'Применить', detail:'Будет изменён только показанный файл.',
    rejectTitle:'Отклонить изменения?',reject:'Отклонить',rejectDetail:'Задача будет отклонена. Файл останется без изменений.',
    restoreTitle:'Восстановить исходный файл?',restore:'Восстановить',restoreDetail:'Версия до применения будет восстановлена из резервной копии.'},
  en:{title:'Apply changes?', cancel:'Cancel', apply:'Apply', detail:'Only the file shown in the preview will be changed.',
    rejectTitle:'Reject changes?',reject:'Reject',rejectDetail:'The task will be rejected. The file will stay unchanged.',
    restoreTitle:'Restore the original file?',restore:'Restore',restoreDetail:'The version before application will be restored from its backup.'}
};

async function decideDisplayedVersion(id,version,action) {
  const {SystemRoot,LOCALAPPDATA,PATH,PATHEXT,TEMP,TMP,USERPROFILE,APPDATA}=process.env;
  try {
    const env=development?{SystemRoot,TEMP,TMP,LOCALAPPDATA:profileStorage(),
      NULL_BRIDGE_PROFILE_ROOT:await realpath(profileRoot())}:{SystemRoot,LOCALAPPDATA,PATH,PATHEXT,TEMP,TMP,USERPROFILE,APPDATA};
    const {stdout}=await run(development?bundledNode:'node.exe',['--no-warnings',join(root,'controller-dev22.mjs'),
      action==='withdraw'?'--withdraw-local':action==='restore'?'--restore-local':action==='reject'?'--reject-local':'--approve-local',id,version],{
      cwd:root,env,
      encoding:'utf8',windowsHide:true,maxBuffer:16384
    });
    const status=JSON.parse(stdout)?.status;
    const expected={withdraw:'REJECTED',restore:'RESTORED',reject:'REJECTED',approve:'APPLIED'}[action];
    return status===expected?status.toLowerCase():'review_required';
  } catch(error) {
    const code=String(error.stderr ?? '').trim();
    if (code==='DEV22_ALREADY_RUNNING'||code==='ACTIVE_TASK_EXISTS') return 'busy';
    if (['PREVIEW_CHANGED','GRANT_GENERATION_CHANGED','STALE_OR_CHANGED_DRAFT',
      'RESTORE_CONFLICT','RESTORE_VERSION_CHANGED','BACKUP_HASH_MISMATCH'].includes(code)) return 'stale';
    return 'review_required';
  }
}

async function loadBridgeProjects() {
  const entry = pathToFileURL(join(__dirname, '..', 'desktop-projects.mjs'));
  const { readDesktopProjects } = await import(entry.href);
  return readDesktopProjects(profileRoot());
}

async function loadBridgeTasks(project) {
  const { readDesktopTasks } = await import(pathToFileURL(join(__dirname,'..','desktop-status.mjs')).href);
  const settings=require('./github-settings.cjs');
  let repository;
  try { repository=settings.readGitHub(profileRoot()).repository; } catch {}
  return readDesktopTasks(dataDirectory(),project,repository);
}

async function loadBridgeFinance(range) {
  const { readDesktopFinance } = await import(pathToFileURL(join(root,'desktop-finance.mjs')).href);
  return readDesktopFinance(profileRoot(),dataDirectory(),range);
}

async function loadBridgeModels() {
  const { readDesktopModels } = await import(pathToFileURL(join(root,'desktop-models.mjs')).href);
  return readDesktopModels(profileRoot(),dataDirectory());
}

async function loadBridgeLogs() {
  const {readDesktopLogs}=await import(pathToFileURL(join(root,'desktop-logs.mjs')).href);
  return readDesktopLogs(profileRoot());
}

async function loadBridgeSettings() {
  const {checkProfile}=await import(pathToFileURL(join(root,'budget-policy-dev7.mjs')).href);
  const profile=checkProfile(JSON.parse((await readFile(join(profileRoot(),'dev6','budget-profile.json'),'utf8')).replace(/^\uFEFF/,'')));
  const {readSandboxStatus}=require('./sandbox-status.cjs');
  return {version:app.getVersion(),msixVersion,windowsStartupTask,paidExecution:profile.paidExecutionEnabled,
    sandbox:await readSandboxStatus(),
    github:development?require('./github-settings.cjs').readGitHub(profileRoot()):undefined,
    openrouter:development?require('./github-settings.cjs').readOpenRouter(profileRoot()):undefined,
    executor:development?require('./github-settings.cjs').readExecutor(profileRoot()):undefined,
    managedRuntime:development?runtimeState():undefined,
    budget:development?{task:profile.task,daily:profile.daily,monthly:profile.monthly}:undefined};
}

async function selectExecutor(win, showDialog=dialog.showOpenDialog) {
  if (!development) return 'unavailable';
  if (authorizingRuntime || runtime.active) return 'busy';
  try {
    const {canceled,filePaths}=await showDialog(win,{
      properties:['openFile'],filters:[{name:'OpenCode',extensions:['exe']}]
    });
    if (canceled || filePaths.length!==1) return 'cancelled';
    if (authorizingRuntime || runtime.active) return 'busy';
    return await require('./github-settings.cjs').saveExecutor(
      profileRoot(),join(root,'policy-lock.mjs'),filePaths[0]);
  } catch (error) {
    return error.message==='POLICY_BUSY'?'busy':'unavailable';
  }
}

async function startRuntime(win, locale) {
  if (!runtime || quitting) return 'unavailable';
  if (checkingConnection || authorizingRuntime || runtime.active) return 'busy';
  authorizingRuntime=true;
  try {
    const budgetPath=join(profileRoot(),'dev6','budget-profile.json');
    const configPath=join(profileRoot(),'bridge.config.json');
    const [config,budget]=await Promise.all([readFile(configPath),readFile(budgetPath)]);
    const settings=require('./github-settings.cjs');
    const github=settings.readGitHub(profileRoot());
    const credentials=await settings.runtimeCredentials(profileRoot());
    if (!credentials.github || !credentials.openrouter) return 'credentials_required';
    if (smoke && (github.repository!=='example/synthetic' || github.owner!=='example' ||
        credentials.github!==smokeGitHubToken || credentials.openrouter!==smokeProviderKey)) return 'unavailable';
    const {checkProfile}=await import(pathToFileURL(join(root,'budget-policy-dev7.mjs')).href);
    const profile=checkProfile(JSON.parse(budget.toString('utf8').replace(/^\uFEFF/,'')));
    if (profile.paidExecutionEnabled || profile.allowPaidFallback) return 'free_required';
    const {SystemRoot,TEMP,TMP}=process.env;
    if (!smoke) {
      const sandbox=SystemRoot && await stat(join(SystemRoot,'System32','WindowsSandbox.exe')).catch(()=>null);
      if (!sandbox?.isFile()) return 'sandbox_required';
    }
    if (await checkExecutor()!=='checked') return 'check_required';
    if (!(await readFile(configPath)).equals(config) || !(await readFile(budgetPath)).equals(budget)) return 'check_required';
    const russian=locale!=='en';
    const {response}=smoke?{response:smokeQueueConfirmation}:await dialog.showMessageBox(win,{
      type:'question',title:russian?'Запустить очередь GitHub?':'Start the GitHub queue?',
      message:github.repository,
      detail:russian?'Worker и контроллер начнут опрашивать этот репозиторий. Разрешённые задачи могут обращаться к бесплатной модели OpenRouter.':
        'The worker and controller will poll this repository. Authorized tasks may call the free OpenRouter model.',
      buttons:russian?['Отмена','Запустить']:['Cancel','Start'],defaultId:0,cancelId:0
    });
    if (response!==1 || quitting) return 'cancelled';
    if (!(await readFile(configPath)).equals(config) || !(await readFile(budgetPath)).equals(budget)) return 'check_required';
    await mkdir(dataDirectory(),{recursive:true});
    if (await realpath(dataDirectory())!==dataDirectory()) return 'unavailable';
    const canonicalProfile=await realpath(profileRoot());
    if (quitting) return 'cancelled';
    return await runtime.start({SystemRoot,TEMP,TMP,LOCALAPPDATA:profileStorage(),
      NULL_BRIDGE_PROFILE_ROOT:canonicalProfile},credentials);
  } catch {
    return 'failed';
  } finally {
    authorizingRuntime=false;
  }
}

async function checkExecutor() {
  if (!development) return 'unavailable';
  let options;
  try {
    const settings=require('./github-settings.cjs');
    const github=settings.readGitHub(profileRoot());
    if (!settings.readExecutor(profileRoot()).configured || !github.repository || !github.owner) {
      return 'incomplete';
    }
    const {SystemRoot,TEMP,TMP}=process.env;
    options={
      cwd:root,env:{SystemRoot,TEMP,TMP,LOCALAPPDATA:profileStorage(),
        NULL_BRIDGE_PROFILE_ROOT:await realpath(profileRoot())},
      encoding:'utf8',windowsHide:true,timeout:8000,maxBuffer:131072
    };
  } catch {
    return 'unavailable';
  }
  try {
    const {stdout}=await run(bundledNode,['--no-warnings',join(root,'worker-v0.2.0.mjs'),'--check'],options);
    if (stdout.trimEnd().split(/\r?\n/).at(-1)!=='NULL_BRIDGE_CHECK_OK') return 'worker_failed';
  } catch {
    return 'worker_failed';
  }
  try {
    const {stdout}=await run(bundledNode,['--no-warnings',join(root,'controller-dev22.mjs'),'--check'],options);
    const result=JSON.parse(stdout);
    return result.status==='DEV22_OFFLINE_OK' && result.networkRequests===0 && result.aiExecutions===0
      ?'checked':'controller_failed';
  } catch {
    return 'controller_failed';
  }
}

async function verifyOpenRouterKey(token,request=fetch) {
  const result=await request('https://openrouter.ai/api/v1/key',{
    method:'GET',redirect:'error',signal:AbortSignal.timeout(10000),
    headers:{Authorization:`Bearer ${token}`,Accept:'application/json'}
  });
  await result.body?.cancel();
  if (result.status===200) return 'verified';
  return result.status===401?'key_rejected':'failed';
}

async function checkFreeModel(win,locale) {
  if (!development || quitting) return 'unavailable';
  if (checkingConnection || authorizingRuntime || runtime.active) return 'busy';
  checkingConnection=true;
  try {
    const {savedConnection}=require('./github-settings.cjs');
    const saved=savedConnection(profileRoot(),'openrouter');
    if (!saved.hasToken || await checkExecutor()!=='checked') return 'incomplete';
    const ru=locale!=='en';
    const {response}=smoke?{response:smokeConnectionConfirmation}:await dialog.showMessageBox(win,{
      type:'question',message:ru?'Проверить модель OpenRouter free?':'Check the OpenRouter free model?',
      detail:ru?'Возможен один бесплатный запрос с тестовой фразой. Очередь останется остановленной.':
        'This may send one free request with a test phrase. The queue stays stopped.',
      buttons:ru?['Отмена','Проверить модель']:['Cancel','Check model'],defaultId:0,cancelId:0
    });
    if (response!==1 || quitting) return 'cancelled';
    const token=await saved.token();
    if (!token || !saved.isCurrent()) return 'changed';
    if (smoke && (token!==smokeProviderKey || !smokeHealthProbe)) return 'unavailable';
    const {SystemRoot,TEMP,TMP}=process.env;
    await mkdir(dataDirectory(),{recursive:true});
    if (await realpath(dataDirectory())!==dataDirectory() || !saved.isCurrent() || quitting) return 'changed';
    const cwd=await realpath(profileRoot());
    if (!saved.isCurrent() || quitting) return 'changed';
    const launch=smoke?smokeHealthProbe:run;
    const {stdout}=await launch(bundledNode,['--no-warnings',join(root,'live.mjs'),'--json'],{
      cwd,env:{SystemRoot,TEMP,TMP,LOCALAPPDATA:profileStorage(),OPENROUTER_API_KEY:token},
      encoding:'utf8',windowsHide:true,timeout:375000,maxBuffer:16384
    });
    const result=JSON.parse(stdout);
    if (!saved.isCurrent()) return 'changed';
    if (result.status==='OK' && result.ready===true) return 'model_ready';
    if (result.status==='SKIPPED') return result.ready===true?'model_cached':'model_cooldown';
    if (['PROBE_TIMEOUT','WSB_TIMEOUT'].includes(result.status)) return 'model_timeout';
    return 'model_failed';
  } catch {
    return 'model_failed';
  } finally { checkingConnection=false; }
}

async function verifySavedConnection(win,locale,provider) {
  if (!development || quitting) return 'unavailable';
  if (checkingConnection || authorizingRuntime || runtime.active) return 'busy';
  checkingConnection=true;
  try {
    const {savedConnection}=require('./github-settings.cjs');
    const saved=savedConnection(profileRoot(),provider);
    if (!saved.hasToken) return 'incomplete';
    let connection;
    if (provider==='github') {
      const {prepareGitHubConnection}=await import(pathToFileURL(join(root,'controller-dev22.mjs')).href);
      connection=prepareGitHubConnection(saved.transport);
    }
    const name=connection?'GitHub':'OpenRouter';
    const russian=locale!=='en';
    const {response}=smoke?{response:smokeConnectionConfirmation}:await dialog.showMessageBox(win,{
      type:'question',
      title:russian?`Проверить подключение ${name}?`:`Check the ${name} connection?`,
      message:connection?`${connection.repository} · ${connection.owner}`:name,
      detail:connection
        ? (russian?'Сохранённый токен будет отправлен на api.github.com для чтения аккаунта и параметров репозитория.':
          'The saved token will be sent to api.github.com to read the account and repository settings.')
        : (russian?'Сохранённый ключ будет отправлен на openrouter.ai для проверки. Модель не запускается.':
          'The saved key will be sent to openrouter.ai for verification. No model runs.'),
      buttons:russian?['Отмена','Проверить']:['Cancel','Check'],defaultId:0,cancelId:0
    });
    if (response!==1 || quitting) return 'cancelled';
    const token=await saved.token();
    if (!token) return 'incomplete';
    if (quitting || !saved.isCurrent()) return 'changed';
    if (smoke && (token!==(connection?smokeGitHubToken:smokeProviderKey) || !smokeConnectionFetch)) return 'unavailable';
    let status='verified';
    if (connection) await connection.verify(token,smokeConnectionFetch);
    else status=await verifyOpenRouterKey(token,smokeConnectionFetch);
    return saved.isCurrent()?status:'changed';
  } catch (error) {
    if (error.message==='INVALID_CONFIG') return 'incomplete';
    if (error.message==='REPOSITORY_REJECTED') return 'rejected';
    return 'failed';
  } finally {
    checkingConnection=false;
  }
}

async function saveGitHub(request) {
  if (!development) return 'unavailable';
  if (checkingConnection || authorizingRuntime || runtime.active) return 'busy';
  try {
    return await require('./github-settings.cjs').saveGitHub(profileRoot(),join(root,'policy-lock.mjs'),request);
  } catch(error) {
    return error.message==='POLICY_BUSY'?'busy':'unavailable';
  }
}

async function saveBudget(request) {
  if (!development) return 'unavailable';
  if (authorizingRuntime || runtime.active) return 'busy';
  try {
    return await require('./github-settings.cjs').saveBudget(profileRoot(),join(root,'policy-lock.mjs'),
      join(root,'budget-policy-dev7.mjs'),request);
  } catch (error) {
    return error.message==='POLICY_BUSY'?'busy':'unavailable';
  }
}

async function saveOpenRouter(request) {
  if (!development) return 'unavailable';
  if (checkingConnection || authorizingRuntime || runtime.active) return 'busy';
  try {
    return await require('./github-settings.cjs').saveOpenRouter(profileRoot(),join(root,'policy-lock.mjs'),request);
  } catch (error) {
    return error.message==='POLICY_BUSY'?'busy':'unavailable';
  }
}

async function loadBridgePreview(id) {
  const { readDesktopPreview } = await import(pathToFileURL(join(__dirname,'..','desktop-status.mjs')).href);
  return readDesktopPreview(profileRoot(),dataDirectory(),id);
}

async function loadBridgeStatus() {
  if (localPreview) {
    const {readDesktopStatus}=await import(pathToFileURL(join(root,'desktop-status.mjs')).href);
    return readDesktopStatus(dataDirectory(),null,null);
  }
  const { SystemRoot, LOCALAPPDATA, PATH, PATHEXT, TEMP, TMP, USERPROFILE, APPDATA } = process.env;
  if (!SystemRoot || !LOCALAPPDATA) throw Error('STATUS_ENV_UNAVAILABLE');
  const executable = join(SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const { stdout } = await run(executable, [
    '-NoLogo', '-NoProfile', '-NonInteractive', '-File',
    join(__dirname, '..', 'Start-NULL-Bridge.ps1'), '-StatusJson'
  ], {
    env: { SystemRoot, LOCALAPPDATA, PATH, PATHEXT, TEMP, TMP, USERPROFILE, APPDATA },
    encoding: 'utf8', windowsHide:true, timeout:8000, maxBuffer:32768
  });
  const snapshot = JSON.parse(stdout);
  if (snapshot?.version !== 1) throw Error('STATUS_VERSION_UNSUPPORTED');
  return snapshot;
}

async function verifyBundledProcesses() {
  const { createOfflineWorkerSupervisor } = require('./offline-worker.cjs');
  const worker = createOfflineWorkerSupervisor(bundledNode);
  try {
    await worker.start();
  } finally {
    const exit = await worker.stop();
    if (exit && exit.code !== 0) throw Error('BUNDLED_WORKER_STOP_FAILED');
  }
  const {SystemRoot,TEMP,TMP}=process.env;
  try {
    await run(bundledNode,['--no-warnings',join(root,'controller-dev22.mjs'),'--check'],{
      cwd:root,env:{SystemRoot,TEMP,TMP,LOCALAPPDATA:profileStorage(),
        NULL_BRIDGE_PROFILE_ROOT:await realpath(profileRoot())},
      encoding:'utf8',windowsHide:true,timeout:8000
    });
  } catch (error) {
    if (error.code === 1 && error.stderr?.trim() === 'INVALID_CONFIG') {
      console.log('Bundled worker verified. Controller read the unconfigured user profile.');
      return;
    }
    throw Error('BUNDLED_CONTROLLER_ENTRY_FAILED');
  }
  throw Error('BUNDLED_CONTROLLER_ACCEPTED_UNCONFIGURED_PROFILE');
}

async function verifyRenderer(win, queueTray) {
  const web = win.webContents;
  const snapshot = await web.executeJavaScript(`new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('DASHBOARD_TIMEOUT')),12000);
    const observer=new MutationObserver(check);
    function check(){
      const state=document.querySelector('main')?.dataset.state;
      if(state!=='ready' && state!=='error')return;
      observer.disconnect();clearTimeout(timer);
      resolve({state,worker:document.querySelector('[data-process=worker]')?.textContent,
        phases:document.querySelectorAll('tbody tr').length});
    }
    observer.observe(document.querySelector('#root'),{subtree:true,childList:true,attributes:true});
    check();
  })`);
  if (snapshot.state !== 'ready' || !snapshot.worker) throw Error('DASHBOARD_STATUS_UNAVAILABLE');
  await verifyKeyboardNavigation(web);
  const controls = await web.executeJavaScript(`(async()=>{
    const buttons=document.querySelectorAll('.sidebar-controls button');
    const render=()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    buttons[0].click();buttons[1].click();await render();
    const changed=document.documentElement.dataset.theme==='light' && document.documentElement.lang==='en';
    buttons[0].click();buttons[1].click();await render();
    return changed && document.documentElement.dataset.theme==='dark' && document.documentElement.lang==='ru';
  })()`);
  if (!controls) throw Error('DASHBOARD_CONTROLS_UNAVAILABLE');
  const dir = process.env.NULL_BRIDGE_DESKTOP_CONCEPTS;
  if (dir && isAbsolute(dir)) {
    for (const concept of ['minimal','underground','hybrid']) {
      await web.executeJavaScript(`new Promise(resolve=>{
        document.documentElement.dataset.concept=${JSON.stringify(concept)};
        requestAnimationFrame(()=>requestAnimationFrame(resolve));
      })`);
      // Allow the hidden Chromium compositor to publish the updated frame.
      await delay(250);
      await writeFile(join(dir,`${concept}.png`),(await web.capturePage()).toPNG(),{flag:'wx'});
    }
  }
  const projectRows = await web.executeJavaScript(`new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('PROJECTS_TIMEOUT')),12000);
    const observer=new MutationObserver(check);
    function check(){
      const state=document.querySelector('#projects')?.dataset.state;
      if(state!=='ready' && state!=='error')return;
      observer.disconnect();clearTimeout(timer);
      resolve(state==='ready'?document.querySelectorAll('#projects tbody tr').length:-1);
    }
    observer.observe(document.querySelector('#root'),{subtree:true,childList:true,attributes:true});
    document.querySelector('nav a[href="#projects"]').click();
    check();
  })`);
  if (projectRows < 0 || (!localPreview && projectRows===0)) throw Error('PROJECTS_UNAVAILABLE');
  if (localPreview && projectRows!==0) throw Error('LOCAL_PROFILE_NOT_EMPTY');
  if (demo) {
    const readiness=await web.executeJavaScript(`document.querySelector('#projects tbody tr')?.textContent.includes('Готов к чтению')`);
    if (!readiness) throw Error('DEMO_PROJECT_READINESS_MISSING');
  }
  if (localPreview) {
    const created=await web.executeJavaScript(`new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(Error('PROJECT_CREATE_TIMEOUT')),12000);
      const observer=new MutationObserver(()=>{
        const row=document.querySelector('#projects tbody tr');
        if(!row || document.querySelector('#projects')?.dataset.state!=='ready')return;
        observer.disconnect();clearTimeout(timer);
        resolve(row.textContent.includes('test-project'));
      });
      observer.observe(document.querySelector('#root'),{subtree:true,childList:true,attributes:true});
      const input=document.querySelector('#new-project-id');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'test-project');
      input.dispatchEvent(new Event('input',{bubbles:true}));
      requestAnimationFrame(()=>document.querySelector('#projects form').requestSubmit());
    })`);
    if (!created) throw Error('PROJECT_CREATE_FAILED');
    const checked=await web.executeJavaScript(`(async()=>{
      const data=await window.bridgeDesktop.readProjects();
      const duplicate=await window.bridgeDesktop.createProject('test-project');
      const invalid=await window.bridgeDesktop.createProject('../escape');
      return data.rows.length===1 && data.rows[0].id==='test-project' &&
        data.rows[0].files?.write===1 && data.rows[0].readiness==='ready' &&
        document.querySelector('#projects tbody tr')?.textContent.includes('Готов к чтению') &&
        data.rows[0].remote==='none' &&
        duplicate==='exists' && invalid==='invalid';
    })()`);
    if (!checked) throw Error('PROJECT_CREATE_VALIDATION_FAILED');
  }
  const preview = process.env.NULL_BRIDGE_DESKTOP_PROJECTS_CAPTURE;
  if (preview && isAbsolute(preview)) {
    // Prime the hidden compositor after replacing the page content.
    await web.capturePage();
    await delay(250);
    await writeFile(preview,(await web.capturePage()).toPNG(),{flag:'wx'});
  }
  const taskState = await web.executeJavaScript(`new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('TASKS_TIMEOUT')),12000);
    const observer=new MutationObserver(check);
    function check(){
      const state=document.querySelector('#tasks')?.dataset.state;
      if(!state || state==='loading')return;
      observer.disconnect();clearTimeout(timer);resolve(state);
    }
    observer.observe(document.querySelector('#root'),{subtree:true,childList:true,attributes:true});
    document.querySelector('nav a[href="#tasks"]').click();
  })`);
  if (taskState==='unavailable') throw Error('TASKS_UNAVAILABLE');
  if (localPreview && taskState!=='missing') throw Error('LOCAL_QUEUE_NOT_EMPTY');
  const taskDetails = await web.executeJavaScript(`(async()=>{
    const first=document.querySelector('#tasks .task-select');
    if(!first)return null;
    first.click();
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    return !!document.querySelector('.task-detail dd');
  })()`);
  if (taskDetails===false) throw Error('TASK_DETAILS_UNAVAILABLE');
  if (demo) {
    const isolated=await web.executeJavaScript(`(async()=>{
      const bridge=window.bridgeDesktop;
      const preview=await bridge.readPreview('demo-1');
      const statuses=await Promise.all([
        bridge.approvePreview('demo-1',preview.reviewId,'ru'),
        bridge.rejectPreview('demo-1',preview.reviewId,'ru'),
        bridge.restoreTask('demo-1','ru'),
        bridge.exportLogs('ru')
      ]);
      return document.title==='NULL Bridge Demo' && preview.state==='available'
        && statuses.every(status=>status==='unavailable');
    })()`);
    if (!isolated) throw Error('DEMO_ISOLATION_CHECK_FAILED');
  }
  const financeState = await web.executeJavaScript(`new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('FINANCE_TIMEOUT')),12000);
    const observer=new MutationObserver(()=>{
      const state=document.querySelector('#finance')?.dataset.state;
      if(!state || state==='loading')return;
      observer.disconnect();clearTimeout(timer);resolve(state);
    });
    observer.observe(document.querySelector('#root'),{subtree:true,childList:true,attributes:true});
    document.querySelector('nav a[href="#finance"]').click();
  })`);
  if(financeState!=='ready')throw Error('FINANCE_UNAVAILABLE');
  const modelRows = await web.executeJavaScript(`new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('MODELS_TIMEOUT')),12000);
    const observer=new MutationObserver(()=>{
      const state=document.querySelector('#models')?.dataset.state;
      if(!state || state==='loading')return;
      observer.disconnect();clearTimeout(timer);
      resolve(state==='ready'?document.querySelectorAll('#models tbody tr').length:-1);
    });
    observer.observe(document.querySelector('#root'),{subtree:true,childList:true,attributes:true});
    document.querySelector('nav a[href="#models"]').click();
  })`);
  if(modelRows<0)throw Error('MODELS_UNAVAILABLE');
  async function checkScreen(id) {
    return web.executeJavaScript(`new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(Error('SCREEN_TIMEOUT')),12000);
      const observer=new MutationObserver(()=>{
        const state=document.getElementById(${JSON.stringify(id)})?.dataset.state;
        if(!state || state==='loading')return;
        observer.disconnect();clearTimeout(timer);resolve(state);
      });
      observer.observe(document.querySelector('#root'),{subtree:true,childList:true,attributes:true});
      document.querySelector('nav a[href="#'+${JSON.stringify(id)}+'"]').click();
    })`);
  }
  const logsState=await checkScreen('logs');
  const settingsState=await checkScreen('settings');
  if(logsState!=='ready'||settingsState!=='ready')throw Error('DIAGNOSTICS_SCREEN_UNAVAILABLE');
  const displayedPackage=await web.executeJavaScript(`document.querySelector('#msix-version')?.textContent ?? null`);
  if (displayedPackage!==(msixVersion??null)) throw Error('MSIX_VERSION_DISPLAY_MISMATCH');
  const startup=await web.executeJavaScript(`(async()=>({
    button:Boolean(document.querySelector('#open-windows-startup')),
    opened:await window.bridgeDesktop.openWindowsStartup()
  }))()`);
  if (startup.button!==windowsStartupTask || startup.opened!==windowsStartupTask) {
    throw Error('WINDOWS_STARTUP_SETTINGS_SMOKE_FAILED');
  }
  if (development) {
    const secret=smokeGitHubToken;
    const saved=await web.executeJavaScript(`(async()=>{
      const token=${JSON.stringify(secret)};
      const form=document.querySelector('#github-repository')?.form;
      if (!form) return false;
      const status=document.querySelector('#github-settings-status');
      const waitForSave=new Promise(resolve=>{
        const observer=new MutationObserver(()=>{
          if (!status.textContent) return;
          observer.disconnect();
          clearTimeout(timer);
          resolve(status.textContent==='Настройки сохранены');
        });
        const timer=setTimeout(()=>{observer.disconnect();resolve(false);},8000);
        observer.observe(status,{childList:true,subtree:true});
      });
      form.elements.repository.value='example/synthetic';
      form.elements.owner.value='example';
      form.elements.token.value=token;
      form.requestSubmit();
      if (!await waitForSave || form.elements.token.value) return false;
      const result=await window.bridgeDesktop.readSettings();
      return result.github.hasToken && result.github.owner==='example' &&
        result.github.repository==='example/synthetic' && !JSON.stringify(result).includes(token);
    })()`);
    const config=await readFile(join(profileRoot(),'bridge.config.json'),'utf8');
    if (!saved || config.includes(secret)) throw Error('GITHUB_SETTINGS_SMOKE_FAILED');
    const cipher=JSON.parse(config).desktopGitHubSecret;
    const decrypted=await require('electron').safeStorage.decryptStringAsync(Buffer.from(cipher,'base64'));
    if (decrypted.result!==secret) throw Error('GITHUB_SETTINGS_DECRYPT_FAILED');
    await verifyGitHubSettings(web);
    const budgetSaved=await web.executeJavaScript(`(async()=>{
      const bridge=window.bridgeDesktop;
      const invalid=await bridge.saveBudget({task:300,daily:200,monthly:100});
      const initial=await bridge.readSettings();
      const form=document.querySelector('#budget-limit-task')?.form;
      if (!form || invalid!=='invalid' || initial.budget.task!==0) return false;
      const status=document.querySelector('#budget-settings-status');
      const waitForSave=new Promise(resolve=>{
        const observer=new MutationObserver(()=>{
          if (!status.textContent) return;
          observer.disconnect();
          clearTimeout(timer);
          resolve(status.textContent==='Лимиты сохранены');
        });
        const timer=setTimeout(()=>{observer.disconnect();resolve(false);},8000);
        observer.observe(status,{childList:true,subtree:true});
      });
      form.elements.task.value='100';
      form.elements.daily.value='200';
      form.elements.monthly.value='300';
      form.requestSubmit();
      if (!await waitForSave) return false;
      const result=await bridge.readSettings();
      return result.paidExecution===false && result.budget.task===100 &&
        result.budget.daily===200 && result.budget.monthly===300;
    })()`);
    if (!budgetSaved) throw Error('BUDGET_SETTINGS_SMOKE_FAILED');
    const providerKey=smokeProviderKey;
    const providerSaved=await web.executeJavaScript(`(async()=>{
      const input=document.querySelector('#openrouter-token');
      if (input?.type!=='password') return false;
      const status=document.querySelector('#openrouter-settings-status');
      const saved=new Promise(resolve=>{
        const observer=new MutationObserver(()=>{
          if (!status.textContent) return;
          observer.disconnect();
          clearTimeout(timer);
          resolve(status.textContent==='Настройки сохранены');
        });
        const timer=setTimeout(()=>{observer.disconnect();resolve(false);},8000);
        observer.observe(status,{childList:true,subtree:true});
      });
      input.value=${JSON.stringify(providerKey)};
      input.form.requestSubmit();
      return await saved && !input.value &&
        (await window.bridgeDesktop.readSettings()).openrouter.hasToken;
    })()`);
    const providerConfig=await readFile(join(profileRoot(),'bridge.config.json'),'utf8');
    if (!providerSaved || providerConfig.includes(providerKey)) throw Error('OPENROUTER_SETTINGS_SMOKE_FAILED');
    const providerCipher=JSON.parse(providerConfig).desktopOpenRouterSecret;
    const decoded=await require('electron').safeStorage.decryptStringAsync(Buffer.from(providerCipher,'base64'));
    if (decoded.result!==providerKey) throw Error('OPENROUTER_SETTINGS_DECRYPT_FAILED');
    await verifyOpenRouterSettings(web);
    await writeFile(join(profileRoot(),'opencode-cli.exe'),'offline smoke fixture',{flag:'wx'});
    const executorChecked=await web.executeJavaScript(`(async()=>{
      const bridge=window.bridgeDesktop;
      if (await bridge.checkExecutor()!=='incomplete') return false;
      const waitFor=async result=>{
        for(let attempt=0;attempt<240;attempt++){
          if(document.querySelector('#executor-status')?.dataset.result===result) return true;
          await new Promise(resolve=>setTimeout(resolve,50));
        }
        return false;
      };
      document.querySelector('#executor-select').click();
      if (!await waitFor('saved')) return false;
      const {executor}=await bridge.readSettings();
      if (!executor.configured || Object.keys(executor).length!==1) return false;
      document.querySelector('#executor-check').click();
      return waitFor('checked');
    })()`);
    if (!executorChecked) throw Error('EXECUTOR_SETTINGS_SMOKE_FAILED');
    let probes=0;
    smokeHealthProbe=async (node,args,options)=>{
      if (node!==bundledNode || args[1]!==join(root,'live.mjs') || args[2]!=='--json' ||
          options.env.OPENROUTER_API_KEY!==smokeProviderKey || options.env.NULL_BRIDGE_GITHUB_TOKEN ||
          options.cwd!==await realpath(profileRoot())) throw Error('HEALTH_PROBE_ENV');
      probes++;
      return {stdout:JSON.stringify({status:'OK',ready:true})};
    };
    try {
      await clickConnectionCheck(web,'openrouter','cancelled','check-model');
      if (probes!==0) throw Error('HEALTH_PROBE_CANCEL');
      smokeConnectionConfirmation=1;
      await clickConnectionCheck(web,'openrouter','model_ready','check-model');
      if (probes!==1) throw Error('HEALTH_PROBE_COUNT');
    } finally {
      smokeConnectionConfirmation=0;
      smokeHealthProbe=undefined;
    }
    const unlinked=await web.executeJavaScript(`(async()=>{
      const bridge=window.bridgeDesktop;
      if (await bridge.saveOpenRouter({token:'invalid',forget:false})!=='invalid') return false;
      if (await bridge.saveOpenRouter({token:'',forget:true})!=='saved') return false;
      const settings=await bridge.readSettings();
      return !settings.openrouter.hasToken && settings.github.hasToken && !settings.paidExecution;
    })()`);
    if (!unlinked) throw Error('OPENROUTER_SETTINGS_UNLINK_FAILED');
    await verifyRuntimeControls(web,async()=>{
      await web.executeJavaScript(`document.querySelector('#setting-close-to-tray').click()`);
      await web.executeJavaScript(`(async()=>{
        await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
        await window.bridgeDesktop.configureTray({locale:'en',closeToTray:localStorage.getItem('closeToTray')==='true',
          queueAlerts:localStorage.getItem('queueAlerts')==='true'});
      })()`);
      win.showInactive();
      win.close();
      if (win.isDestroyed() || win.isVisible()) throw Error('TRAY_SMOKE_HIDE_FAILED');
      const [open,status,stop]=queueTray.menu().items;
      if (status.label!=='Queue running' || !stop.enabled) throw Error('TRAY_SMOKE_MENU_FAILED');
      stop.click();
      for (let attempt=0;runtime.active && attempt<120;attempt++) await delay(50);
      if (queueTray.menu().items[1].label!=='Queue stopped') throw Error('TRAY_SMOKE_STATUS_FAILED');
      open.click();
      if (!win.isVisible()) throw Error('TRAY_SMOKE_RESTORE_FAILED');
      await win.loadFile(page,{hash:'settings'});
      const saved=await web.executeJavaScript(`(async()=>{
        for(let attempt=0;attempt<120;attempt++){
          const setting=document.querySelector('#setting-close-to-tray');
          if (setting) return setting.checked;
          await new Promise(resolve=>setTimeout(resolve,50));
        }
        return false;
      })()`);
      if (!saved) throw Error('TRAY_SMOKE_PREFERENCE_FAILED');
    });
    const configFile=join(profileRoot(),'bridge.config.json');
    const validConfig=await readFile(configFile,'utf8');
    const invalidConfig=JSON.parse(validConfig);
    invalidConfig.transport.repository='example/..';
    try {
      await writeFile(configFile,JSON.stringify(invalidConfig));
      const status=await web.executeJavaScript('window.bridgeDesktop.checkExecutor()');
      if (status!=='controller_failed') throw Error('CONTROLLER_PREFLIGHT_SMOKE_FAILED');
    } finally {
      await writeFile(configFile,validConfig);
    }
  }
  if (demo) {
    const mascotWorks=await web.executeJavaScript(`(async()=>{
      const render=()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
      const selectResult=async()=>{
        document.querySelector('nav a[href="#tasks"]').click();
        await render();
        const row=Array.from(document.querySelectorAll('#tasks .task-select')).find(button=>button.textContent==='styles.css');
        if (!row) throw Error('DEMO_RESULT_MISSING');
        row.click();
        await render();
      };
      await selectResult();
      const mascot=document.querySelector('.mascot-byte');
      if (!mascot) return false;
      await mascot.decode();
      document.querySelector('nav a[href="#settings"]').click();
      await render();
      document.querySelector('#setting-mascots').click();
      await selectResult();
      return !document.querySelector('.mascot-byte') && !!document.querySelector('.task-detail dd');
    })()`);
    if (!mascotWorks) throw Error('DEMO_RESULT_MASCOT_FAILED');
  }
  console.log(JSON.stringify({...snapshot,projectRows,taskState,taskDetails,financeState,modelRows,logsState,settingsState}));
  if (development) {
    notifyTray('preview');
    if (smokeNotifications.length) throw Error('PREVIEW_ALERT_DEFAULT_SMOKE_FAILED');
    const previewEnabled=await web.executeJavaScript(`(async()=>{
      const setting=document.querySelector('#setting-preview-alerts');
      if (!setting || setting.checked) return false;
      setting.click();
      for(let attempt=0;attempt<120;attempt++){
        if (localStorage.getItem('previewAlerts')==='true') {
          await window.bridgeDesktop.configureTray({locale:'en',
            closeToTray:localStorage.getItem('closeToTray')==='true',queueAlerts:false,previewAlerts:true});
          return true;
        }
        await new Promise(resolve=>setTimeout(resolve,50));
      }
      return false;
    })()`);
    notifyTray('preview');
    const previewNotice=smokeNotifications.shift();
    if (!previewEnabled || previewNotice?.iconType!=='info' ||
        previewNotice.content!=='A preview is ready. Open Tasks to review it.') {
      throw Error('PREVIEW_ALERT_SMOKE_FAILED');
    }
    smokeQueueConfirmation=1;
    try {
      const enabled=await web.executeJavaScript(`(async()=>{
        const setting=document.querySelector('#setting-queue-alerts');
        if (!setting || setting.checked) return false;
        setting.click();
        for(let attempt=0;attempt<120;attempt++){
          if (localStorage.getItem('queueAlerts')==='true') return true;
          await new Promise(resolve=>setTimeout(resolve,50));
        }
        return false;
      })()`);
      await web.executeJavaScript(`window.bridgeDesktop.configureTray({locale:'en',
        closeToTray:localStorage.getItem('closeToTray')==='true',
        queueAlerts:localStorage.getItem('queueAlerts')==='true',
        previewAlerts:localStorage.getItem('previewAlerts')==='true'})`);
      if (!enabled || await startRuntime(win,'en')!=='running' || !smokeWorker?.kill()) {
        throw Error('QUEUE_ALERT_SMOKE_FIXTURE_FAILED');
      }
      for (let attempt=0;runtime.active && attempt<120;attempt++) await delay(50);
      if (runtime.active || runtime.state!=='failed' || smokeNotifications.length!==1 ||
          smokeNotifications[0].content!=='The worker stopped unexpectedly. Check Settings → Runtime.') {
        throw Error('QUEUE_ALERT_SMOKE_FAILED');
      }
      if (await startRuntime(win,'en')!=='running') throw Error('TRAY_SMOKE_RESTART_FAILED');
      await queueTray.quit();
      if (!runtime.active || quitting) throw Error('TRAY_SMOKE_CANCEL_QUIT_FAILED');
      smokeQueueConfirmation=2;
      app.once('will-quit',()=>{
        if (runtime.active || runtime.state!=='stopped' || smokeNotifications.length!==1) {
          console.error('TRAY_SMOKE_QUIT_FAILED');
          app.exit(1);
        }
      });
      await queueTray.quit();
      if (!quitting) throw Error('TRAY_SMOKE_QUIT_NOT_STARTED');
      return;
    } finally {
      smokeQueueConfirmation=0;
      if (!quitting) await runtime.stop();
    }
  }
  app.quit();
}

async function verifyKeyboardNavigation(web) {
  const debuggerSession=web.debugger;
  debuggerSession.attach();
  try {
    async function press(key, virtualKey) {
      const events=key==='Enter'?['rawKeyDown','char','keyUp']:['rawKeyDown','keyUp'];
      for (const type of events) {
        await debuggerSession.sendCommand('Input.dispatchKeyEvent',{
          type,key,code:key,windowsVirtualKeyCode:virtualKey,...(type==='char'?{text:'\r'}:{})
        });
      }
    }
    for (const width of [620,1240]) {
      await debuggerSession.sendCommand('Emulation.setDeviceMetricsOverride',{
        width,height:720,deviceScaleFactor:1,mobile:false
      });
      const before=await web.executeJavaScript(`(() => {
        document.body.tabIndex=-1;
        document.body.focus();
        document.body.removeAttribute('tabindex');
        return location.hash;
      })()`);
      await press('Tab',9);
      const visible=await web.executeJavaScript(`(() => {
        const button=document.activeElement;
        return button.matches('.skip-navigation') && getComputedStyle(button).clipPath==='none';
      })()`);
      if (!visible) throw Error('SKIP_NAVIGATION_FOCUS_UNAVAILABLE');
      await press('Enter',13);
      const reached=await web.executeJavaScript(`({
        target:document.activeElement.id, width:window.innerWidth, route:location.hash
      })`);
      if (reached.target!=='overview' || reached.width!==width || reached.route!==before) {
        throw Error('SKIP_NAVIGATION_CONTENT_UNAVAILABLE '+JSON.stringify(reached));
      }
      await press('Tab',9);
      if (!await web.executeJavaScript(`document.activeElement.matches('#overview button.refresh')`)) {
        throw Error('SKIP_NAVIGATION_TAB_ORDER_UNAVAILABLE');
      }
    }
  } finally {
    await debuggerSession.sendCommand('Emulation.clearDeviceMetricsOverride');
    debuggerSession.detach();
  }
}

async function clickConnectionCheck(web,provider,expected,suffix='check-connection') {
  const reached=await web.executeJavaScript(`(async()=>{
    const selector='#${provider}-${suffix}';
    let button=document.querySelector(selector);
    for (let attempt=0;(!button || button.disabled) && attempt<80;attempt++) {
      await new Promise(resolve=>setTimeout(resolve,50));
      button=document.querySelector(selector);
    }
    const status=document.querySelector('#${provider}-settings-status');
    if (!button || button.disabled || !status) return 'button unavailable';
    button.click();
    for (let attempt=0;attempt<160;attempt++) {
      if (status.dataset.state===${JSON.stringify(expected)} && !button.disabled) return 'ok';
      await new Promise(resolve=>setTimeout(resolve,50));
    }
    return status.dataset.state || 'empty status';
  })()`);
  if (reached!=='ok') throw Error(`${provider.toUpperCase()}_CHECK_SMOKE_${expected.toUpperCase()}: ${reached}`);
}

async function verifyOpenRouterSettings(web) {
  let requests=0;
  let status=200;
  smokeConnectionFetch=async (url,options)=>{
    if (url!=='https://openrouter.ai/api/v1/key' || options.method!=='GET' || options.redirect!=='error' ||
        options.headers.Authorization!==`Bearer ${smokeProviderKey}`) throw Error('UNEXPECTED_OPENROUTER_CHECK_REQUEST');
    requests++;
    return new Response(null,{status});
  };
  try {
    await clickConnectionCheck(web,'openrouter','cancelled');
    if (requests!==0) throw Error('OPENROUTER_CHECK_SMOKE_CANCEL_REQUEST');
    smokeConnectionConfirmation=1;
    await clickConnectionCheck(web,'openrouter','verified');
    status=401;
    await clickConnectionCheck(web,'openrouter','key_rejected');
    if (requests!==2) throw Error('OPENROUTER_CHECK_SMOKE_GETS');
  } finally {
    smokeConnectionConfirmation=0;
    smokeConnectionFetch=undefined;
  }
}

async function verifyGitHubSettings(web) {
  const user='https://api.github.com/user';
  const repo='https://api.github.com/repos/example/synthetic';
  const requests=[];
  let privateRepository=true;
  smokeConnectionFetch=async (url,options)=>{
    if (options.method!=='GET' || options.redirect!=='error' ||
        options.headers.Authorization!==`Bearer ${smokeGitHubToken}`) throw Error('UNEXPECTED_GITHUB_CHECK_REQUEST');
    requests.push(url);
    if (url===user) return Response.json({login:'example'});
    if (url===repo) return Response.json({full_name:'example/synthetic',private:privateRepository,has_issues:true,archived:false});
    throw Error('UNEXPECTED_GITHUB_CHECK_REQUEST');
  };
  try {
    await clickConnectionCheck(web,'github','cancelled');
    if (requests.length) throw Error('GITHUB_CHECK_SMOKE_CANCEL_REQUEST');
    smokeConnectionConfirmation=1;
    await clickConnectionCheck(web,'github','verified');
    if (requests.join()!==[user,repo].join()) throw Error('GITHUB_CHECK_SMOKE_GETS');
    privateRepository=false;
    await clickConnectionCheck(web,'github','rejected');
    if (requests.slice(2).join()!==[user,repo].join()) throw Error('GITHUB_CHECK_SMOKE_REJECTION_GETS');
  } finally {
    smokeConnectionConfirmation=0;
    smokeConnectionFetch=undefined;
  }
}

async function verifyRuntimeControls(web, verifyTray) {
  const {saveOpenRouter}=require('./github-settings.cjs');
  if (await saveOpenRouter(profileRoot(),join(root,'policy-lock.mjs'),
    {token:smokeProviderKey,forget:false})!=='saved') throw Error('RUNTIME_SMOKE_KEY_FAILED');
  await writeFile(join(profileRoot(),'mock-github.cjs'),`
    const {appendFileSync}=require('node:fs');
    const {join}=require('node:path');
    const repo='https://api.github.com/repos/example/synthetic';
    globalThis.fetch=async (url, options)=>{
      if (process.env.NULL_BRIDGE_GITHUB_TOKEN!==${JSON.stringify(smokeGitHubToken)} ||
          process.env.OPENROUTER_API_KEY!==${JSON.stringify(smokeProviderKey)} ||
          options?.method!=='GET') throw Error('UNEXPECTED_RUNTIME_SMOKE_REQUEST');
      if (url==='https://api.github.com/user') return Response.json({login:'example'});
      if (url===repo) return Response.json({full_name:'example/synthetic',private:true,has_issues:true,archived:false});
      if (url===repo+'/issues?state=open&per_page=100') {
        const service=process.env.NULL_BRIDGE_DESKTOP_REVIEW==='1'?'controller':'worker';
        appendFileSync(join(__dirname,service+'.polled'),'1');
        return Response.json([]);
      }
      throw Error('UNEXPECTED_RUNTIME_SMOKE_REQUEST');
    };
  `,{flag:'wx'});
  async function toggle(state) {
    const result=await web.executeJavaScript(`(async()=>{
      const button=document.querySelector('#runtime-toggle');
      const status=document.querySelector('#runtime-status');
      if (!button || button.disabled || !status) return {reached:false,state:'unavailable'};
      button.click();
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
      for(let attempt=0;attempt<240;attempt++){
        if (!button.disabled && status.dataset.state===${JSON.stringify(state)}) return {reached:true};
        await new Promise(resolve=>setTimeout(resolve,50));
      }
      return {reached:false,state:status.dataset.state,message:status.textContent};
    })()`);
    if (!result.reached) throw Error(`RUNTIME_SMOKE_STATE_${state.toUpperCase()} (${result.state}) ${result.message??''}`);
  }
  try {
    await toggle('stopped');
    if (runtime.active) throw Error('RUNTIME_SMOKE_CANCEL_FAILED');
    smokeQueueConfirmation=1;
    await toggle('running');
    for (const service of ['controller','worker']) {
      const marker=join(profileRoot(),service+'.polled');
      for (let attempt=0;attempt<40;attempt++) {
        if (await stat(marker).catch(()=>null)) break;
        if (attempt===39) throw Error('RUNTIME_SMOKE_POLL_MISSING_'+service.toUpperCase());
        await delay(50);
      }
    }
    await toggle('stopped');
    if (runtime.active) throw Error('RUNTIME_SMOKE_STOP_FAILED');
    await toggle('running');
    await verifyTray();
    if (runtime.active) throw Error('TRAY_SMOKE_STOP_FAILED');
  } finally {
    smokeQueueConfirmation=0;
    await runtime.stop();
  }
}

function createQueueTray(win) {
  const size=32;
  const pixels=Buffer.alloc(size*size*4);
  for (let y=0;y<size;y++) {
    for (let x=0;x<size;x++) {
      const letter=y>=7 && y<25 && ((x>=7 && x<11) || (x>=21 && x<25) ||
        (x>=11 && x<21 && Math.abs(x-(7+(y-7)*.84))<=2));
      pixels.writeUInt32LE(letter?0xffe5ff45:0xff111111,(y*size+x)*4);
    }
  }
  const tray=new Tray(nativeImage.createFromBitmap(pixels,{width:size,height:size}));
  tray.setToolTip('NULL Bridge');
  let locale='ru';
  let closeToTray=false;
  let queueAlerts=false;
  let previewAlerts=false;
  let askingToQuit=false;
  const text={
    ru:{open:'Открыть NULL Bridge',stop:'Остановить очередь',quit:'Выход',
      stopped:'Очередь остановлена',starting:'Очередь запускается',running:'Очередь работает',
      stopping:'Очередь останавливается',failed:'Сбой очереди',
      worker:'Worker завершился неожиданно. Откройте «Настройки → Режим работы».',
      controller:'Контроллер завершился неожиданно. Откройте «Настройки → Режим работы».',
      preview:'Предпросмотр готов. Откройте раздел «Задачи».',
      exit:'Завершить работу очереди и выйти из NULL Bridge?',cancel:'Отмена'},
    en:{open:'Open NULL Bridge',stop:'Stop queue',quit:'Quit',
      stopped:'Queue stopped',starting:'Queue starting',running:'Queue running',
      stopping:'Queue stopping',failed:'Queue failed',
      worker:'The worker stopped unexpectedly. Check Settings → Runtime.',
      controller:'The controller stopped unexpectedly. Check Settings → Runtime.',
      preview:'A preview is ready. Open Tasks to review it.',
      exit:'Stop the queue and quit NULL Bridge?',cancel:'Cancel'}
  };
  function show() {
    if (quitting || win.isDestroyed()) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  }
  async function quit() {
    if (quitting || askingToQuit) return;
    if (runtime.active || authorizingRuntime) {
      askingToQuit=true;
      try {
        show();
        const copy=text[locale];
        const {response}=smoke?{response:smokeQueueConfirmation===2?1:0}:await dialog.showMessageBox(win,{
          type:'question',message:copy.exit,buttons:[copy.cancel,copy.quit],defaultId:0,cancelId:0,noLink:true
        });
        if (response!==1) return;
      } catch {
        return;
      } finally { askingToQuit=false; }
    }
    app.quit();
  }
  function menu() {
    const copy=text[locale];
    const state=runtimeState();
    return Menu.buildFromTemplate([
      {label:copy.open,click:show},
      {label:copy[state],enabled:false},
      {label:copy.stop,enabled:runtime.active && state!=='stopping',click:()=>runtime.stop()},
      {type:'separator'},
      {label:copy.quit,click:()=>{void quit();}}
    ]);
  }
  win.on('close',event=>{
    if (quitting || !closeToTray) return;
    event.preventDefault();
    win.hide();
  });
  notifyTray=event=>{
    const preview=event==='preview';
    if (!(preview?previewAlerts:queueAlerts) || quitting || tray.isDestroyed()) return;
    const options={title:'NULL Bridge',content:text[locale][event],iconType:preview?'info':'warning',
      noSound:true,respectQuietTime:true};
    if (smoke) smokeNotifications.push(options);
    else {
      try { tray.displayBalloon(options); }
      catch { /* The event remains visible in the application. */ }
    }
  };
  win.once('closed',()=>{
    notifyTray=undefined;
    tray.destroy();
  });
  tray.on('click',show);
  tray.on('balloon-click',show);
  tray.on('right-click',()=>tray.popUpContextMenu(menu()));
  return {show,menu,quit,configure(preferences) {
    locale=preferences?.locale==='en'?'en':'ru';
    closeToTray=preferences?.closeToTray===true;
    queueAlerts=preferences?.queueAlerts===true;
    previewAlerts=preferences?.previewAlerts===true;
  }};
}

async function start() {
  await app.whenReady();
  if (localPreview) await require('./local-profile.cjs')(profileRoot(),development);
  const storage = session.fromPartition('persist:null-bridge-desktop');
  storage.setPermissionRequestHandler((_contents, _permission, respond)=>respond(false));
  storage.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*']},(_request,respond)=>respond({cancel:true}));

  const win = new BrowserWindow({
    title:demo?'NULL Bridge Demo':development?'NULL Bridge Development':localPreview?'NULL Bridge Preview':'NULL Bridge', width:1240, height:870, minWidth:580, minHeight:600,
    autoHideMenuBar:true, show:false,
    webPreferences:{session:storage, preload:join(__dirname,'preload.cjs'),
      contextIsolation:true, sandbox:true, nodeIntegration:false, devTools:!smoke,
      paintWhenInitiallyHidden:true}
  });
  if (!smoke) win.once('ready-to-show',()=>win.show());
  const queueTray=development?createQueueTray(win):undefined;
  app.on('second-instance',()=>{
    if (queueTray) queueTray.show();
    else if (!win.isDestroyed() && !quitting) {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    }
  });
  const web = win.webContents;
  web.setWindowOpenHandler(()=>({action:'deny'}));
  web.on('will-navigate',event=>event.preventDefault());
  let displayed;
  let confirming=false;
  async function preview(id) {
    displayed=undefined;
    const {version,project,...visible}=await loadBridgePreview(id);
    if (visible.state!=='available') return visible;
    const reviewId=randomUUID();
    displayed={id,reviewId,version,project,file:visible.file};
    return {...visible,reviewId};
  }
  async function decide(request,reject) {
    if ((localPreview && !development) || smoke || confirming || !displayed || displayed.id!==request?.id ||
        displayed.reviewId!==request.reviewId) return 'unavailable';
    if (authorizingRuntime || runtime?.active) return 'busy';
    const selected=displayed;
    displayed=undefined;
    confirming=true;
    try {
      const copy=confirmation[request.locale==='en'?'en':'ru'];
      const title=reject?copy.rejectTitle:copy.title;
      const {response}=await dialog.showMessageBox(win,{type:'question',title,
        message:title,detail:`${selected.project} / ${selected.file}\n${selected.id}\n\n${reject?copy.rejectDetail:copy.detail}`,
        buttons:[copy.cancel,reject?copy.reject:copy.apply],defaultId:0,cancelId:0,noLink:true});
      if (response!==1) {
        displayed ??= selected;
        return 'cancelled';
      }
      return await decideDisplayedVersion(selected.id,selected.version,reject?'reject':'approve');
    } finally { confirming=false; }
  }
  async function withdrawTask(request) {
    if (!development || smoke || confirming) return 'unavailable';
    if (authorizingRuntime || runtime?.active) return 'busy';
    confirming=true;
    try {
      const {readSubmittedTask}=await import(pathToFileURL(join(root,'desktop-status.mjs')).href);
      const task=readSubmittedTask(dataDirectory(),request?.id);
      if (!task) return 'stale';
      const en=request.locale==='en';
      const action=en?'Withdraw task':'Отозвать задачу';
      const detail=en?'The worker may finish the request. Bridge will reject its result.':
        'Worker может завершить запрос. Bridge отклонит его результат.';
      const {response}=await dialog.showMessageBox(win,{type:'question',message:action+'?',
        detail:task.project+' / '+task.file+'\n'+task.id+'\n\n'+detail,
        buttons:[en?'Cancel':'Отмена',action],defaultId:0,cancelId:0,noLink:true});
      if (response!==1) return 'cancelled';
      return await decideDisplayedVersion(task.id,task.digest,'withdraw');
    } finally { confirming=false; }
  }
  async function restoreTask(request) {
    if ((localPreview && !development) || smoke || confirming) return 'unavailable';
    if (authorizingRuntime || runtime?.active) return 'busy';
    confirming=true;
    try {
      const { readDesktopRestoration } = await import(pathToFileURL(join(root,'desktop-status.mjs')).href);
      const selected=readDesktopRestoration(profileRoot(),dataDirectory(),request?.id);
      if (!selected) return 'stale';
      const copy=confirmation[request.locale==='en'?'en':'ru'];
      const {response}=await dialog.showMessageBox(win,{type:'question',title:copy.restoreTitle,
        message:copy.restoreTitle,
        detail:`${selected.project} / ${selected.file}\n${selected.id}\n\n${copy.restoreDetail}`,
        buttons:[copy.cancel,copy.restore],defaultId:0,cancelId:0,noLink:true});
      if (response!==1) return 'cancelled';
      return await decideDisplayedVersion(selected.id,selected.version,'restore');
    } finally { confirming=false; }
  }
  async function exportLogs(locale) {
    if(smoke) return 'unavailable';
    const data=await loadBridgeLogs();
    if(data.state!=='available')return 'unavailable';
    const title=locale==='en'?'Export diagnostics':'Экспорт диагностики';
    const {canceled,filePath}=await dialog.showSaveDialog(win,{title,defaultPath:'null-bridge-diagnostics.json',
      filters:[{name:'JSON',extensions:['json']}]});
    if(canceled||!filePath)return 'cancelled';
    try {
      await writeFile(filePath,JSON.stringify({version:1,events:data.rows},null,2)+'\n',{flag:'wx'});
      return 'saved';
    } catch { return 'unavailable'; }
  }
  const demoHandlers=demo?require('./demo-data.cjs')(app.getVersion()):null;
  async function changeProjectAccess(request) {
    if (!development || smoke || confirming || !request ||
        typeof request.id!=='string' || !/^[a-z0-9_-]{1,48}$/.test(request.id) ||
        typeof request.grant!=='boolean') return 'unavailable';
    confirming=true;
    try {
      const en=request.locale==='en';
      const {updateRemoteAccess,reviewRemoteAccess}=await import(pathToFileURL(join(__dirname,'..','remote-access-dev235.mjs')).href);
      const review=request.grant?reviewRemoteAccess(profileRoot(),request.id):null;
      const detail=review?[(en?'Read':'Чтение')+' · '+review.readable.join(', '),
        (en?'Write':'Запись')+' · '+review.writable.join(', ')].join('\n'):request.id;
      const action=request.grant ? (en?'Grant remote access':'Разрешить удалённый доступ') :
        (en?'Revoke remote access':'Отозвать удалённый доступ');
      const {response}=await dialog.showMessageBox(win,{type:'question',message:action+' · '+request.id,
        buttons:[en?'Cancel':'Отмена',action],defaultId:0,cancelId:0,noLink:true});
      if (response!==1) return 'cancelled';
      updateRemoteAccess(profileRoot(),request.grant?'--grant':'--revoke',request.id,review?.version);
      return 'updated';
    } finally { confirming=false; }
  }
  async function createLocalProject(id) {
    if (!localPreview) return 'unavailable';
    const {createProject}=await import(pathToFileURL(join(__dirname,'create-project.mjs')).href);
    return createProject(profileRoot(),id);
  }
  async function importLocalProject(id) {
    if (!localPreview || smoke) return 'unavailable';
    const {canceled,filePaths}=await dialog.showOpenDialog(win,{
      properties:['openFile'],filters:[{name:'HTML',extensions:['html']}]
    });
    if (canceled || filePaths.length!==1) return 'cancelled';
    const {createProject,readImportFile,importErrorStatus}=await import(pathToFileURL(join(__dirname,'create-project.mjs')).href);
    try { return createProject(profileRoot(),id,readImportFile(filePaths[0])); }
    catch (error) { return importErrorStatus(error); }
  }
  async function importLocalSelection(id) {
    if (!localPreview || smoke) return 'unavailable';
    const {canceled,filePaths}=await dialog.showOpenDialog(win,{properties:['openFile','multiSelections']});
    if (canceled) return 'cancelled';
    const {createProject,readImportSelection,importErrorStatus}=await import(pathToFileURL(join(__dirname,'create-project.mjs')).href);
    try { return createProject(profileRoot(),id,readImportSelection(filePaths)); }
    catch (error) { return importErrorStatus(error); }
  }
  async function importLocalFolder(id) {
    if (!localPreview || smoke) return 'unavailable';
    const {canceled,filePaths}=await dialog.showOpenDialog(win,{properties:['openDirectory']});
    if (canceled || filePaths.length!==1) return 'cancelled';
    const {createProject,readImportFolder,importErrorStatus}=await import(pathToFileURL(join(__dirname,'create-project.mjs')).href);
    try { return createProject(profileRoot(),id,readImportFolder(filePaths[0])); }
    catch (error) { return importErrorStatus(error); }
  }
  for (const [channel,read] of [['bridge:status',loadBridgeStatus],['bridge:projects',loadBridgeProjects],
    ['bridge:project-access',changeProjectAccess],['bridge:create-project',createLocalProject],
    ['bridge:import-project',importLocalProject],
    ['bridge:import-project-files',importLocalSelection],
    ['bridge:import-project-folder',importLocalFolder],
    ['bridge:tasks',loadBridgeTasks],['bridge:preview',preview],['bridge:approve',request=>decide(request,false)],
    ['bridge:reject',request=>decide(request,true)],['bridge:withdraw',withdrawTask],['bridge:restore',restoreTask],['bridge:finance',loadBridgeFinance],
    ['bridge:models',loadBridgeModels],['bridge:logs',loadBridgeLogs],['bridge:settings',loadBridgeSettings],
    ['bridge:save-github',saveGitHub],
    ['bridge:verify-github',locale=>confirming?'busy':verifySavedConnection(win,locale,'github')],
    ['bridge:check-free-model',locale=>confirming?'busy':checkFreeModel(win,locale)],
    ['bridge:verify-openrouter',locale=>confirming?'busy':verifySavedConnection(win,locale,'openrouter')],
    ['bridge:save-budget',saveBudget],
    ['bridge:save-openrouter',saveOpenRouter],
    ['bridge:select-executor',()=>selectExecutor(win,smoke?
      async()=>({canceled:false,filePaths:[join(await realpath(profileRoot()),'opencode-cli.exe')]}):undefined)],
    ['bridge:check-executor',checkExecutor],
    ['bridge:runtime-state',runtimeState],
    ['bridge:open-windows-startup',async()=>{
      if (!windowsStartupTask) return false;
      if (!smoke) await shell.openExternal('ms-settings:startupapps');
      return true;
    }],
    ['bridge:tray-preferences',preferences=>queueTray?.configure(preferences)],
    ['bridge:start-runtime',locale=>confirming?'busy':startRuntime(win,locale)],
    ['bridge:stop-runtime',()=>runtime?.stop()??'unavailable'],
    ['bridge:export-logs',exportLogs]]) {
    ipcMain.handle(channel,async (event,argument)=>{
      if (event.sender!==web || event.senderFrame!==web.mainFrame ||
          event.senderFrame.url.split('#',1)[0]!==pathToFileURL(page).href) throw Error('INVALID_BRIDGE_SENDER');
      try {
        if (demoHandlers) return demoHandlers.get(channel)?.(argument) ?? 'unavailable';
        return await read(argument);
      }
      catch { throw Error('BRIDGE_READ_UNAVAILABLE'); }
    });
  }
  await win.loadFile(page);
  if (smoke) {
    if (demo || localPreview) {
      const firstRunKey=JSON.stringify(localPreview?'preview.firstRun':'demo.firstRun');
      const firstRunRoute=JSON.stringify(development?'#settings':localPreview?'#projects':'#tasks');
      const completed=await web.executeJavaScript(`(async()=>{
        const render=()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
        const click=async(step)=>{
          const button=document.querySelector('[data-step="'+step+'"] button.refresh');
          if(!button) throw Error('FIRST_RUN_STEP_MISSING');
          button.click();await render();
        };
        await render();await click(0);
        const [language,theme]=document.querySelectorAll('.first-run-options select');
        language.value='en';language.dispatchEvent(new Event('change',{bubbles:true}));
        theme.value='light';theme.dispatchEvent(new Event('change',{bubbles:true}));
        await render();
        const changed=document.documentElement.lang==='en' && document.documentElement.dataset.theme==='light';
        await click(1);
        return changed && localStorage.getItem(${firstRunKey})==='2';
      })()`);
      if (!completed) throw Error('FIRST_RUN_PREFERENCES_UNAVAILABLE');
      await win.loadFile(page);
      const resumed=await web.executeJavaScript(`(async()=>{
        const render=()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
        await render();
        const finish=document.querySelector('[data-step="2"] button.refresh');
        if(!finish || !document.activeElement.matches('[data-step="2"] h1'))return false;
        if (${localPreview}) {
          const readiness=await new Promise(resolve=>{
            const observer=new MutationObserver(check);
            const timer=setTimeout(()=>{observer.disconnect();resolve(false);},17000);
            function check(){
              const status=document.querySelector('[data-sandbox-state]');
              if(!status || status.dataset.sandboxState==='loading')return;
              observer.disconnect();clearTimeout(timer);
              resolve(status.textContent.includes('Windows Sandbox'));
            }
            observer.observe(document.querySelector('#root'),{subtree:true,childList:true,attributes:true});
            check();
          });
          if(!readiness)return false;
        }
        finish.click();await render();
        const routed=location.hash===${firstRunRoute} && localStorage.getItem(${firstRunKey})==='done' &&
          document.activeElement.matches('main'+${firstRunRoute}+' h1');
        if (${development} && (finish.textContent!=='Open settings' || !document.querySelector('main#settings'))) return false;
        document.querySelectorAll('.sidebar-controls button').forEach(button=>button.click());
        document.querySelector('nav a[href="#overview"]').click();
        await render();
        return routed;
      })()`);
      if (!resumed) throw Error('FIRST_RUN_RESUME_FAILED');
    }
    if (development) await verifyBundledProcesses();
    await verifyRenderer(win,queueTray);
  }
}

app.on('window-all-closed',()=>app.quit());
app.on('before-quit',event=>{
  quitting=true;
  if (!runtime?.active) return;
  event.preventDefault();
  void runtime.stop().then(()=>app.quit());
});
if (!smoke && !app.requestSingleInstanceLock()) app.quit();
else start().catch(error=>{console.error(error.message);app.exit(1);});
