import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Projects, type ProjectSnapshot } from './projects';
import { Tasks, type TaskSnapshot, type PreviewSnapshot, type ApprovalStatus } from './tasks';
import { Finance, type FinanceRange, type FinanceSnapshot } from './finance';
import { Models, type ModelsSnapshot } from './models';
import { Logs, Settings, type LogsSnapshot, type SettingsSnapshot } from './diagnostics';
import { FirstRun } from './first-run';

const phases = ['previewed','submitted','sending','applying','restoring','review_required','applied','restored','no_changes','rejected'] as const;
type Phase = typeof phases[number];
type Status = {
  version: 1;
  processes: { workerCandidates: number | null; controllerCandidates: number | null };
  queue: { state: 'available'; counts: Record<Phase, number>; other: number }
    | { state: 'missing' | 'unavailable' };
};
declare global { interface Window { bridgeDesktop: { readStatus(): Promise<Status>;
  changeProjectAccess(request:{id:string;grant:boolean;locale:string}):Promise<'updated'|'cancelled'|'unavailable'>;
  readProjects(): Promise<ProjectSnapshot>; createProject(id:string):Promise<'created'|'invalid'|'exists'|'limit'|'unavailable'>;
  importProject(id:string):Promise<'created'|'invalid'|'exists'|'limit'|'size'|'content'|'changed'|'unavailable'|'cancelled'>; readTasks(project?:string): Promise<TaskSnapshot>;
  importProjectFiles(id:string):ReturnType<typeof window.bridgeDesktop.importProject>;
  importProjectFolder(id:string):Promise<'created'|'invalid'|'exists'|'limit'|'size'|'content'|'changed'|'unavailable'|'cancelled'>;
  readPreview(id:string): Promise<PreviewSnapshot>;
  approvePreview(id:string,reviewId:string,locale:string): Promise<ApprovalStatus>;
  rejectPreview(id:string,reviewId:string,locale:string): Promise<ApprovalStatus>;
  withdrawTask(id:string,locale:string): Promise<ApprovalStatus>;
  restoreTask(id:string,locale:string): Promise<ApprovalStatus>;
  readFinance(range:FinanceRange): Promise<FinanceSnapshot>; readModels(): Promise<ModelsSnapshot>;
  readLogs():Promise<LogsSnapshot>;readSettings():Promise<SettingsSnapshot>;
  saveGitHub(request:{repository:string;owner:string;token:string;forget:boolean}):Promise<string>;
  verifyGitHub(locale:string):Promise<string>;
  checkFreeModel(locale:string):Promise<string>;
  verifyOpenRouter(locale:string):Promise<string>;
  saveBudget(request:{task:number;daily:number;monthly:number}):Promise<string>;
  saveOpenRouter(request:{token:string;forget:boolean}):Promise<string>;
  selectExecutor():Promise<string>;
  checkExecutor():Promise<string>;
  runtimeState():Promise<string>;
  openWindowsStartup():Promise<boolean>;
  configureTray(preferences:{locale:Locale;closeToTray:boolean;queueAlerts:boolean;previewAlerts:boolean}):Promise<void>;
  startRuntime(locale:string):Promise<string>;
  stopRuntime():Promise<string>;
  exportLogs(locale:string):Promise<'saved'|'cancelled'|'unavailable'> } } }

const copy = {
  ru: {
    logs:'Журнал', settings:'Настройки',
    navigation:'Разделы', skipNavigation:'К содержимому', dashboard:'Обзор', queue:'Очередь', services:'Процессы', header:'Рабочий стол', projects:'Проекты', finance:'Финансы', models:'Модели',
    power:'Светлая тема', dark:'Тёмная тема', lang:'Переключить на английский', refresh:'Обновить',
    loading:'Читаем локальный статус…', error:'Не удалось получить локальный статус. Попробуйте обновить.',
    local:'Локальная сводка', queueCaption:'Задачи по этапам', worker:'Worker', controller:'Контроллер',
    processNote:'Сведения о процессах Windows. Подключение к GitHub и моделям здесь не проверяется.',
    none:'Процесс не обнаружен', one:'Процесс обнаружен', multiple:'Обнаружено несколько процессов', unknown:'Нет данных',
    phase:'Этап', tasks:'Задачи', other:'Другие этапы', checked:'Обновлено', missing:'Журнал очереди ещё не создан.',
    unavailable:'Журнал очереди недоступен.', empty:'В журнале пока нет задач.',
    phases:{previewed:'Ожидают подтверждения',submitted:'Переданы worker',sending:'Отправляются',
      applying:'Применяются',restoring:'Восстанавливаются',review_required:'Нужна проверка',applied:'Применены',restored:'Восстановлены',
      no_changes:'Без изменений',rejected:'Отклонены'}
  },
  en: {
    logs:'Logs', settings:'Settings',
    navigation:'Sections', skipNavigation:'Skip to content', dashboard:'Overview', queue:'Queue', services:'Processes', header:'Workspace', projects:'Projects', finance:'Finance', models:'Models',
    power:'Light theme', dark:'Dark theme', lang:'Switch to Russian', refresh:'Refresh',
    loading:'Reading local status…', error:'Could not read local status. Try refreshing.',
    local:'Local status', queueCaption:'Tasks by stage', worker:'Worker', controller:'Controller',
    processNote:'Windows process observations. GitHub and model connections are checked separately.',
    none:'Process not detected', one:'Process detected', multiple:'Multiple processes detected', unknown:'Unavailable',
    phase:'Stage', tasks:'Tasks', other:'Other stages', checked:'Updated', missing:'The queue database has not been created.',
    unavailable:'The queue database is unavailable.', empty:'There are no tasks in the queue yet.',
    phases:{previewed:'Awaiting approval',submitted:'Submitted to worker',sending:'Sending',
      applying:'Applying',restoring:'Restoring',review_required:'Needs review',applied:'Applied',restored:'Restored',no_changes:'No changes',rejected:'Rejected'}
  }
};
type Locale = keyof typeof copy;
type Labels = typeof copy[Locale];

function ProcessRow({ name, label, observed, labels }: {
  name:string; label:string; observed:number|null; labels:Labels;
}) {
  const tone = observed === null ? 'unknown' : observed === 0 ? 'offline' : observed === 1 ? 'seen' : 'warning';
  const text = {unknown:labels.unknown, offline:labels.none, seen:labels.one, warning:labels.multiple}[tone];
  return <li className="process-row" data-process={name}>
    <span className="process-icon" aria-hidden="true"><i/></span>
    <span className="process-label">{label}</span>
    <span className="process-value" data-tone={tone}><i aria-hidden="true"/>{text}
      {observed !== null && observed > 1 ? ` · ${observed}` : ''}</span>
  </li>;
}

function Queue({ queue, labels, locale, mascots }: {queue?:Status['queue']; labels:Labels; locale:Locale; mascots:boolean}) {
  const number = new Intl.NumberFormat(locale);
  if (!queue) return <p className="panel-message">{labels.unknown}</p>;
  if (queue.state === 'unavailable') return <p className="panel-message">{labels.unavailable}</p>;
  if (queue.state === 'missing' || (!phases.some(phase=>queue.counts[phase]) && !queue.other))
    return <div className="mascot-empty"><p className="panel-message">{queue.state === 'missing' ? labels.missing : labels.empty}</p>{mascots && <img className="mascot mascot-ghost" src="mascots/ghost.png" alt="" />}</div>;
  return <table aria-label={labels.queueCaption}>
    <thead><tr><th scope="col">{labels.phase}</th><th scope="col">{labels.tasks}</th></tr></thead>
    <tbody>{phases.map(phase=><tr key={phase} data-phase={phase}>
      <th scope="row"><i className="phase-dot" aria-hidden="true"/>{labels.phases[phase]}</th>
      <td>{number.format(queue.counts[phase] ?? 0)}</td>
    </tr>)}{queue.other>0 && <tr><th scope="row">{labels.other}</th><td>{number.format(queue.other)}</td></tr>}</tbody>
  </table>;
}

function Dashboard() {
  const [locale,setLocale] = useState<Locale>(()=>localStorage.getItem('locale')==='en'?'en':'ru');
  const [light,setLight] = useState(()=>localStorage.getItem('theme')==='light');
  const [mascots,setMascots] = useState(()=>localStorage.getItem('mascots')!=='hidden');
  const [closeToTray,setCloseToTray] = useState(()=>localStorage.getItem('closeToTray')==='true');
  const [queueAlerts,setQueueAlerts] = useState(()=>localStorage.getItem('queueAlerts')==='true');
  const [previewAlerts,setPreviewAlerts] = useState(()=>localStorage.getItem('previewAlerts')==='true');
  const [snapshot,setSnapshot] = useState<Status>();
  const [state,setState] = useState<'loading'|'ready'|'error'>('loading');
  const [updated,setUpdated] = useState<Date>();
  const [route,setRoute] = useState(()=>location.hash);
  const previewOnboarding=document.documentElement.hasAttribute('data-preview');
  const developmentOnboarding=document.documentElement.hasAttribute('data-development');
  const firstRunKey=previewOnboarding?'preview.firstRun':'demo.firstRun';
  const firstRunRoute=developmentOnboarding?'#settings':previewOnboarding?'#projects':'#tasks';
  const focusAfterFirstRun=useRef(false);
  const [firstStep,setFirstStep] = useState<number|null>(()=>{
    if (!previewOnboarding && !document.documentElement.hasAttribute('data-demo')) return null;
    switch (localStorage.getItem(firstRunKey)) {
      case 'done': return null;
      case '1': return 1;
      case '2': return 2;
      default: return 0;
    }
  });
  const showProjects=route==='#projects';
  const showTasks=route==='#tasks' || route.startsWith('#tasks?');
  const taskProject=new URLSearchParams(route.split('?')[1]).get('project') ?? '';
  const showFinance=route==='#finance';
  const showModels=route==='#models';
  const showLogs=route==='#logs';
  const showSettings=route==='#settings';
  const overview=!showProjects&&!showTasks&&!showFinance&&!showModels&&!showLogs&&!showSettings;
  const labels = copy[locale];

  async function refresh() {
    setState('loading');
    try {
      setSnapshot(await window.bridgeDesktop.readStatus());
      setUpdated(new Date());
      setState('ready');
    } catch {
      setSnapshot(undefined);
      setUpdated(undefined);
      setState('error');
    }
  }

  useEffect(()=>{if(firstStep===null) void refresh()},[firstStep]);
  useEffect(()=>{
    if (firstStep!==null || route!==firstRunRoute || !focusAfterFirstRun.current) return;
    focusAfterFirstRun.current=false;
    const heading=document.querySelector<HTMLElement>(`main${firstRunRoute} h1`);
    if (heading) {
      heading.tabIndex=-1;
      heading.focus();
    }
  },[firstStep,route,firstRunRoute]);
  useEffect(()=>{
    const change=()=>setRoute(location.hash);
    window.addEventListener('hashchange',change);
    return ()=>window.removeEventListener('hashchange',change);
  },[]);
  useEffect(()=>{
    document.documentElement.lang=locale;
    document.documentElement.dataset.theme=light?'light':'dark';
    localStorage.setItem('locale',locale);
    localStorage.setItem('theme',light?'light':'dark');
    localStorage.setItem('mascots',mascots?'shown':'hidden');
  },[locale,light,mascots]);
  useEffect(()=>{
    localStorage.setItem('closeToTray',String(closeToTray));
    localStorage.setItem('queueAlerts',String(queueAlerts));
    localStorage.setItem('previewAlerts',String(previewAlerts));
    void window.bridgeDesktop.configureTray({locale,closeToTray,queueAlerts,previewAlerts}).catch(()=>{});
  },[locale,closeToTray,queueAlerts,previewAlerts]);

  if(firstStep!==null) return <FirstRun step={firstStep} locale={locale} light={light} mascots={mascots}
    mode={developmentOnboarding?'development':previewOnboarding?'preview':'demo'}
    onLocale={setLocale} onTheme={setLight}
    onStep={step=>{localStorage.setItem(firstRunKey,String(step));setFirstStep(step);}}
    onFinish={()=>{
      focusAfterFirstRun.current=true;
      localStorage.setItem(firstRunKey,'done');
      location.hash=firstRunRoute;
      setRoute(firstRunRoute);
      setFirstStep(null);
    }}/>;

  return <div className="shell">
    <button type="button" className="skip-navigation" onClick={event=>{
      const main=event.currentTarget.parentElement?.querySelector('main');
      if (main) {
        main.tabIndex=-1;
        main.focus();
      }
    }}>{labels.skipNavigation}</button>
    <aside className="sidebar">
      <div className="brand"><span className="brand-mark" aria-hidden="true"/>{document.title}</div>
      <nav aria-label={labels.navigation}>
        <a className={overview?'current':undefined} aria-current={overview?'page':undefined} href="#overview"><span aria-hidden="true">◇</span>{labels.dashboard}</a>
        <a className={showProjects?'current':undefined} aria-current={showProjects?'page':undefined} href="#projects"><span aria-hidden="true">▤</span>{labels.projects}</a>
        <a className={showTasks?'current':undefined} aria-current={showTasks?'page':undefined} href="#tasks"><span aria-hidden="true">≡</span>{labels.tasks}</a>
        <a className={showFinance?'current':undefined} aria-current={showFinance?'page':undefined} href="#finance"><span aria-hidden="true">◫</span>{labels.finance}</a>
        <a className={showModels?'current':undefined} aria-current={showModels?'page':undefined} href="#models"><span aria-hidden="true">✦</span>{labels.models}</a>
        <a className={showLogs?'current':undefined} aria-current={showLogs?'page':undefined} href="#logs"><span aria-hidden="true">≣</span>{labels.logs}</a>
        <a className={showSettings?'current':undefined} aria-current={showSettings?'page':undefined} href="#settings"><span aria-hidden="true">⚙</span>{labels.settings}</a>
      </nav>
      <div className="sidebar-controls">
        <button type="button" className="icon-button" onClick={()=>setLight(!light)}
          aria-label={light?labels.dark:labels.power} title={light?labels.dark:labels.power}>
          <span aria-hidden="true">{light?'◐':'☼'}</span>
        </button>
        <button type="button" className="icon-button locale" onClick={()=>setLocale(locale==='ru'?'en':'ru')}
          aria-label={labels.lang} title={labels.lang}>{locale.toUpperCase()}</button>
      </div>
    </aside>
    {showProjects ? <Projects locale={locale}/> : showTasks ? <Tasks key={route} project={taskProject} locale={locale} phases={labels.phases} mascots={mascots}/> :
      showFinance ? <Finance locale={locale}/> : showModels ? <Models locale={locale}/> :
      showLogs ? <Logs locale={locale}/> : showSettings ? <Settings locale={locale} light={light} mascots={mascots}
        closeToTray={closeToTray} onCloseToTray={setCloseToTray} queueAlerts={queueAlerts} onQueueAlerts={setQueueAlerts}
        previewAlerts={previewAlerts} onPreviewAlerts={setPreviewAlerts}
        onMascots={setMascots} onLocale={setLocale} onTheme={setLight}/> :
      <main id="overview" data-state={state}>
      <header className="page-header">
        <div><p className="eyebrow">{labels.local}</p><h1>{labels.header}</h1></div>
        <button type="button" className="refresh" disabled={state==='loading'} onClick={()=>void refresh()}>
          <span aria-hidden="true">↻</span>{labels.refresh}
        </button>
      </header>
      <div className="status-line" role="status">
        {state==='loading'?labels.loading:state==='error'?labels.error:updated &&
          <>{labels.checked} <time dateTime={updated.toISOString()}>{new Intl.DateTimeFormat(locale,
            {hour:'2-digit',minute:'2-digit',second:'2-digit'}).format(updated)}</time></>}
      </div>
      <div className="workspace-panels">
      <section id="processes" className="panel processes-panel" aria-labelledby="process-heading">
        <div className="panel-head"><h2 id="process-heading">{labels.services}</h2><p>{labels.processNote}</p></div>
        <ul className="processes">
          <ProcessRow name="worker" label={labels.worker} observed={snapshot?.processes.workerCandidates ?? null} labels={labels}/>
          <ProcessRow name="controller" label={labels.controller} observed={snapshot?.processes.controllerCandidates ?? null} labels={labels}/>
        </ul>
      </section>
      <section id="queue" className="panel queue" aria-labelledby="queue-heading">
        <div className="panel-head"><h2 id="queue-heading">{labels.queue}</h2><p><a className="panel-link" href="#tasks">{labels.queueCaption} →</a></p></div>
        <Queue queue={snapshot?.queue} labels={labels} locale={locale} mascots={mascots}/>
      </section>
      </div>
    </main>}
  </div>;
}

createRoot(document.getElementById('root')!).render(<Dashboard/>);
