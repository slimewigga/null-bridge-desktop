import React, { useEffect, useState } from 'react';

const text={
  ru:{logs:'Журнал',settings:'Настройки',local:'Локальный профиль',refresh:'Обновить',export:'Экспорт JSON',
    filter:'Номер GitHub Issue',loading:'Читаем локальные данные…',unavailable:'Данные недоступны.',
    missing:'Журнал worker ещё не создан.',empty:'Подходящих событий нет.',saved:'Диагностика сохранена.',
    exportFailed:'Не удалось сохранить диагностику. Выберите новый файл.',time:'Время',issue:'Задача',event:'Событие',
    mascots:'Показывать маскотов',closeToTray:'Сворачивать в трей при закрытии окна',appearance:'Интерфейс',language:'Язык',theme:'Тема',dark:'Тёмная',light:'Светлая',runtime:'Режим работы',
    queueAlerts:'Уведомлять о сбоях фоновой очереди',
    previewAlerts:'Уведомлять о готовом предпросмотре',
    startupSettings:'Автозагрузка в Windows',startupFailed:'Не удалось открыть настройки автозагрузки Windows.',
    version:'Версия Desktop',msixVersion:'Версия пакета MSIX',paid:'Платное выполнение',disabled:'Отключено',enabled:'Включено',
    sandbox:'Windows Sandbox',sandboxStates:{enabled:'Компонент включён',disabled:'Компонент отключён',
      pending:'Требуется завершить изменение компонента',unknown:'Не удалось определить состояние'},
    sandboxHint:'Состояние компонента не подтверждает возможность запуска Sandbox.',
    statuses:{started:'Запущено',executed:'Обработано',failed:'Ошибка выполнения',review_required:'Нужна проверка',
      closed_failed:'Закрыто с ошибкой',completed:'Завершено',processing_error:'Ошибка обработки'}},
  en:{logs:'Logs',settings:'Settings',local:'Local profile',refresh:'Refresh',export:'Export JSON',
    filter:'GitHub issue number',loading:'Reading local data…',unavailable:'Data is unavailable.',
    missing:'The worker log has not been created.',empty:'No matching events.',saved:'Diagnostics saved.',
    exportFailed:'Could not save diagnostics. Choose a new file.',time:'Time',issue:'Task',event:'Event',
    mascots:'Show mascots',closeToTray:'Keep running in the tray when the window closes',appearance:'Interface',language:'Language',theme:'Theme',dark:'Dark',light:'Light',runtime:'Runtime',
    queueAlerts:'Notify me when the background queue fails',
    previewAlerts:'Notify me when a preview is ready',
    startupSettings:'Windows startup apps',startupFailed:'Could not open Windows startup settings.',
    version:'Desktop version',msixVersion:'MSIX package version',paid:'Paid execution',disabled:'Disabled',enabled:'Enabled',
    sandbox:'Windows Sandbox',sandboxStates:{enabled:'Feature enabled',disabled:'Feature disabled',
      pending:'Feature change is pending',unknown:'Could not determine feature state'},
    sandboxHint:'The feature state does not confirm that Sandbox can start.',
    statuses:{started:'Started',executed:'Processed',failed:'Execution failed',review_required:'Needs review',
      closed_failed:'Closed with errors',completed:'Completed',processing_error:'Processing error'}}
};
type Locale=keyof typeof text;
type Code=keyof typeof text.en.statuses;
export type LogsSnapshot={state:'available';rows:{time:string;issue:number;status:Code}[]}
  |{state:'missing'|'unavailable'};
type GitHubSnapshot={repository:string;owner:string;hasToken:boolean};
type BudgetLimits={task:number;daily:number;monthly:number};
export type SettingsSnapshot={version:string;msixVersion?:string;windowsStartupTask?:boolean;paidExecution:boolean;sandbox?:'enabled'|'disabled'|'pending'|'unknown';
  github?:GitHubSnapshot;openrouter?:{hasToken:boolean};budget?:BudgetLimits;executor?:{configured:boolean};managedRuntime?:string};

const runtimeText={
  ru:{start:'Запустить очередь',stop:'Остановить очередь',starting:'Запуск…',stopping:'Остановка…',
    stopped:'Остановлена',running:'Worker и контроллер запущены',failed:'Процесс завершился с ошибкой.',
    credentials_required:'Сохраните токен GitHub и ключ OpenRouter.',sandbox_required:'Windows Sandbox недоступен.',
    check_required:'Проверьте конфигурацию OpenCode и GitHub.',free_required:'Отключите платное выполнение и платный резерв.',
    busy:'Дождитесь завершения текущей операции.',unavailable:'Управление недоступно.',
    hint:'Остановите очередь перед применением или откатом изменений. Текущая операция завершится при остановке.'},
  en:{start:'Start queue',stop:'Stop queue',starting:'Starting…',stopping:'Stopping…',
    stopped:'Stopped',running:'Worker and controller are running',failed:'A process exited with an error.',
    credentials_required:'Save your GitHub token and OpenRouter key.',sandbox_required:'Windows Sandbox is unavailable.',
    check_required:'Check your OpenCode and GitHub configuration.',free_required:'Disable paid execution and paid fallback.',
    busy:'Wait for the current operation to finish.',unavailable:'Runtime controls are unavailable.',
    hint:'Stop the queue before applying or restoring changes. The current operation will finish during shutdown.'}
};

function RuntimeControls({locale,initial}:{locale:Locale;initial:string}) {
  const copy=runtimeText[locale];
  const [state,setState]=useState(initial);
  const [feedback,setFeedback]=useState('');
  const [pending,setPending]=useState(false);
  useEffect(()=>{
    let mounted=true;
    async function refresh() {
      try {
        const value=await window.bridgeDesktop.runtimeState();
        if (mounted) setState(value);
      } catch {}
    }
    void refresh();
    const timer=setInterval(refresh,1000);
    return ()=>{mounted=false;clearInterval(timer);};
  },[]);
  async function run(stop:boolean) {
    setPending(true);
    setFeedback('');
    try {
      const result=await (stop?window.bridgeDesktop.stopRuntime():window.bridgeDesktop.startRuntime(locale));
      setState(await window.bridgeDesktop.runtimeState());
      if (!['cancelled','running','stopped'].includes(result)) setFeedback(result);
    } catch {
      setFeedback('unavailable');
    } finally {
      setPending(false);
    }
  }
  const running=state==='running';
  return <>
    <div className="project-toolbar">
      <button id="runtime-toggle" className="refresh" type="button"
        disabled={pending || state==='starting' || state==='stopping'} onClick={()=>void run(running)}>
        {running?copy.stop:copy.start}
      </button>
    </div>
    <p id="runtime-status" className="panel-message" role="status" data-state={state}>
      {copy[state as keyof typeof copy]??copy.unavailable}
      {feedback && feedback!==state && <> {copy[feedback as keyof typeof copy]??copy.unavailable}</>}
    </p>
    <p className="panel-message">{copy.hint}</p>
  </>;
}

const executorText={
  ru:{choose:'Выбрать opencode-cli.exe',check:'Проверить конфигурацию',
    configured:'Файл выбран',missing:'Выберите локальный исполняемый файл OpenCode.',
    hint:'Офлайн-проверка worker и контроллера. OpenCode и Windows Sandbox не запускаются.',
    saved:'Путь сохранён',invalid:'Выберите локальный файл opencode-cli.exe.',
    incomplete:'Укажите репозиторий и аккаунт GitHub и выберите файл OpenCode.',
    checked:'Локальные проверки worker и контроллера пройдены.',
    worker_failed:'Проверка worker не пройдена. Проверьте файл OpenCode и настройки профиля.',
    controller_failed:'Проверка контроллера не пройдена. Проверьте GitHub и разрешения проектов.',
    busy:'Профиль занят. Повторите попытку.',unavailable:'Настройка недоступна.'},
  en:{choose:'Choose opencode-cli.exe',check:'Check configuration',
    configured:'File selected',missing:'Select a local OpenCode executable.',
    hint:'Offline check for the worker and controller. OpenCode and Windows Sandbox stay stopped.',
    saved:'Path saved',invalid:'Select a local opencode-cli.exe file.',
    incomplete:'Set a GitHub repository and account and choose the OpenCode file.',
    checked:'Local worker and controller checks passed.',
    worker_failed:'Worker check failed. Review the OpenCode file and profile settings.',
    controller_failed:'Controller check failed. Review GitHub and project permissions.',
    busy:'Profile is busy. Try again.',unavailable:'Settings unavailable.'}
};

function ExecutorSettings({locale,configured,onSaved}:{locale:Locale;configured:boolean;onSaved:()=>Promise<void>}) {
  const copy=executorText[locale];
  const [pending,setPending]=useState(false);
  const [status,setStatus]=useState('');
  async function run(action:'selectExecutor'|'checkExecutor') {
    setPending(true);
    setStatus('');
    try {
      const result=await window.bridgeDesktop[action]();
      if (result==='saved') await onSaved();
      setStatus(result==='cancelled'?'':result);
    } catch {
      setStatus('unavailable');
    } finally {
      setPending(false);
    }
  }
  return <section className="panel" aria-labelledby="executor-heading">
    <div className="panel-head"><h2 id="executor-heading">OpenCode</h2></div>
    <p className="panel-message" id="executor-hint">{configured?copy.configured:copy.missing} {copy.hint}</p>
    <div className="project-toolbar" aria-describedby="executor-hint">
      <button id="executor-select" type="button" className="refresh" disabled={pending}
        onClick={()=>void run('selectExecutor')}>{copy.choose}</button>
      <button id="executor-check" type="button" className="refresh" disabled={pending}
        onClick={()=>void run('checkExecutor')}>{copy.check}</button>
    </div>
    <p id="executor-status" className="panel-message" role="status"
      data-result={status}>{status?(copy[status as keyof typeof copy]??copy.unavailable):''}</p>
  </section>;
}

const limitFields=['task','daily','monthly'] as const;
const budgetText={
  ru:{heading:'Лимиты бюджета',task:'На задачу',daily:'На день',monthly:'На месяц',
    hint:'Суммы в копейках. Действуют после перезапуска worker. Платные запуски отключены.',
    save:'Сохранить лимиты',saved:'Лимиты сохранены',invalid:'Введи целые неотрицательные суммы. Лимит задачи ≤ дневного ≤ месячного.',
    busy:'Профиль занят. Повтори попытку',unavailable:'Не удалось сохранить лимиты'},
  en:{heading:'Budget limits',task:'Per task',daily:'Per day',monthly:'Per month',
    hint:'Amounts in kopecks. Changes take effect after the worker restarts. Paid runs are disabled.',
    save:'Save limits',saved:'Limits saved',invalid:'Enter nonnegative integers. The task limit must be at most the daily limit, and the daily limit at most the monthly limit.',
    busy:'Profile is busy. Try again',unavailable:'Could not save limits'}
};

function BudgetSettings({locale,limits}:{locale:Locale;limits:BudgetLimits}) {
  const copy=budgetText[locale];
  const [pending,setPending]=useState(false);
  const [status,setStatus]=useState('');
  return <section className="panel" aria-labelledby="budget-settings-heading">
    <div className="panel-head"><h2 id="budget-settings-heading">{copy.heading}</h2></div>
    <p className="panel-message" id="budget-settings-hint">{copy.hint}</p>
    <form className="project-toolbar" aria-describedby="budget-settings-hint" onSubmit={async event=>{
      event.preventDefault();
      const data=new FormData(event.currentTarget);
      const value=(key:string)=>{
        const raw=data.get(key);
        return typeof raw==='string' && /^\d+$/.test(raw)?Number(raw):NaN;
      };
      setPending(true);
      setStatus('');
      try {
        setStatus(await window.bridgeDesktop.saveBudget({task:value('task'),daily:value('daily'),monthly:value('monthly')}));
      } catch { setStatus('unavailable'); }
      finally { setPending(false); }
    }}>
      {limitFields.map(key=><React.Fragment key={key}>
        <label htmlFor={`budget-limit-${key}`}>{copy[key]}</label>
        <input id={`budget-limit-${key}`} name={key} defaultValue={limits[key]} inputMode="numeric"
          pattern="[0-9]+" maxLength={16} required/>
      </React.Fragment>)}
      <button type="submit" className="refresh" disabled={pending}>{copy.save}</button>
    </form>
    <p className="panel-message" role="status" id="budget-settings-status">{status?(copy[status as keyof typeof copy]??copy.unavailable):''}</p>
  </section>;
}

const githubText={
  ru:{repository:'Репозиторий',owner:'Разрешённый аккаунт GitHub',token:'Новый токен GitHub',
    savedToken:'Токен сохранён в профиле',missingToken:'Токен не указан',save:'Сохранить',forget:'Отвязать токен',
    saved:'Настройки сохранены',invalid:'Проверь репозиторий, аккаунт и токен',
    busy:'Профиль занят. Повтори попытку',unavailable:'Не удалось сохранить настройки',
    storage_unavailable:'Защищённое хранилище недоступно'},
  en:{repository:'Repository',owner:'Allowed GitHub account',token:'New GitHub token',
    savedToken:'Token saved in this profile',missingToken:'No token configured',save:'Save',forget:'Unlink token',
    saved:'Settings saved',invalid:'Check the repository, account and token',
    busy:'Profile is busy. Try again',unavailable:'Could not save settings',
    storage_unavailable:'Secure storage is unavailable'}
};

const githubCheckText={
  ru:{button:'Проверить сохранённое подключение',verified:'Чтение аккаунта и репозитория подтверждено. Права записи не проверялись.',
    cancelled:'Проверка отменена',changed:'Настройки изменились. Повтори проверку.',
    incomplete:'Сохрани репозиторий, аккаунт и токен GitHub',
    rejected:'Аккаунт или репозиторий не соответствует настройкам и правилам доступа',
    failed:'Не удалось проверить подключение GitHub'},
  en:{button:'Check saved connection',verified:'Account and repository read access confirmed. Write access was not checked.',
    cancelled:'Check cancelled',changed:'Settings changed. Run the check again.',
    incomplete:'Save the GitHub repository, account and token',
    rejected:'The account or repository does not match the settings and access policy',
    failed:'Could not check the GitHub connection'}
};

const openRouterCheckText={
  ru:{model_ready:'Модель ответила на тестовый запрос.',model_cached:'Действует предыдущая успешная проверка.',
    model_cooldown:'Действует период ожидания после предыдущей проверки.',model_timeout:'Время проверки истекло.',
    model_failed:'Проверка модели не пройдена.',verified:'OpenRouter принял ключ',key_rejected:'OpenRouter отклонил ключ',
    incomplete:'Сохрани ключ OpenRouter',failed:'Не удалось проверить подключение OpenRouter'},
  en:{model_ready:'The model answered the test request.',model_cached:'The previous successful check is still valid.',
    model_cooldown:'The previous check is still in cooldown.',model_timeout:'The model check timed out.',
    model_failed:'The model check failed.',verified:'OpenRouter accepted the key',key_rejected:'OpenRouter rejected the key',
    incomplete:'Save the OpenRouter key',failed:'Could not check the OpenRouter connection'}
};

function CredentialSettings({locale,profile,provider,onSaved}:{locale:Locale;profile:{hasToken:boolean;repository?:string;owner?:string};
  provider:'github'|'openrouter';onSaved:()=>Promise<void>}) {
  const github=provider==='github';
  const copy={...githubText[locale],...(!github && (locale==='ru'
    ? {token:'Ключ OpenRouter',invalid:'Проверь формат ключа OpenRouter'}
    : {token:'OpenRouter API key',invalid:'Check the OpenRouter API key format'}))};
  const [pending,setPending]=useState(false);
  const [status,setStatus]=useState('');
  const checkCopy={...githubCheckText[locale],...(!github && openRouterCheckText[locale])};
  async function checkSavedConnection(model=false) {
    setPending(true);
    setStatus('');
    try {
      const result=await (model?window.bridgeDesktop.checkFreeModel(locale):github?window.bridgeDesktop.verifyGitHub(locale):window.bridgeDesktop.verifyOpenRouter(locale));
      setStatus(result==='unavailable'?'failed':result);
    } catch { setStatus('failed'); }
    finally { setPending(false); }
  }
  return <section className="panel" aria-labelledby={`${provider}-heading`}>
    <div className="panel-head"><h2 id={`${provider}-heading`}>{github?'GitHub':'OpenRouter'}</h2></div>
    <form className="project-toolbar" autoComplete="off" onSubmit={async event=>{
      event.preventDefault();
      const form=event.currentTarget;
      const data=new FormData(form,(event.nativeEvent as SubmitEvent).submitter);
      const token=form.elements.namedItem('token') as HTMLInputElement;
      const forget=data.get('action')==='forget';
      setPending(true);
      setStatus('');
      try {
        const credential={token:forget?'':token.value,forget};
        const result=github?await window.bridgeDesktop.saveGitHub({
          repository:String(data.get('repository')).trim(),owner:String(data.get('owner')).trim(),
          ...credential
        }):await window.bridgeDesktop.saveOpenRouter(credential);
        setStatus(result);
        if (result==='saved') { token.value=''; await onSaved(); }
      } catch { setStatus('unavailable'); }
      finally { setPending(false); }
    }}>
      {github && <>
        <label htmlFor="github-repository">{copy.repository}</label>
        <input id="github-repository" name="repository" defaultValue={profile.repository} placeholder="owner/repo" maxLength={140} required/>
        <label htmlFor="github-owner">{copy.owner}</label>
        <input id="github-owner" name="owner" defaultValue={profile.owner} maxLength={39} required/>
      </>}
      <label htmlFor={`${provider}-token`}>{copy.token}</label>
      <input id={`${provider}-token`} name="token" type="password" autoComplete="new-password" maxLength={512}/>
      <button type="submit" className="refresh" disabled={pending}>{copy.save}</button>
      {profile.hasToken && <button type="submit" name="action" value="forget" className="refresh" disabled={pending}>{copy.forget}</button>}
    </form>
    <p className="panel-message">{profile.hasToken?copy.savedToken:copy.missingToken}</p>
    <button id={`${provider}-check-connection`} type="button" className="refresh" onClick={()=>void checkSavedConnection()}
      disabled={pending || !profile.hasToken || (github && (!profile.repository || !profile.owner))}>{checkCopy.button}</button>
    {!github && <button id="openrouter-check-model" type="button" className="refresh"
      onClick={()=>void checkSavedConnection(true)} disabled={pending || !profile.hasToken}>
      {locale==='ru'?'Проверить модель OpenRouter free':'Check the OpenRouter free model'}
    </button>}
    <p id={`${provider}-settings-status`} className="panel-message" role="status" data-state={status}>
      {status?(copy[status as keyof typeof copy]??checkCopy[status as keyof typeof checkCopy]??copy.unavailable):''}
    </p>
  </section>;
}

export function SandboxReadiness({locale,state}:{locale:Locale;state:SettingsSnapshot['sandbox']|'loading'}) {
  const copy=text[locale];
  return <>
    <p role="status" data-sandbox-state={state ?? 'unknown'}>
      {copy.sandbox}{' · '}{state==='loading'?copy.loading:copy.sandboxStates[state ?? 'unknown']}
    </p>
    <p>{copy.sandboxHint}</p>
  </>;
}

export function Logs({locale}:{locale:Locale}) {
  const copy=text[locale];
  const [snapshot,setSnapshot]=useState<LogsSnapshot>();
  const [query,setQuery]=useState('');
  const [message,setMessage]=useState('');
  const [exporting,setExporting]=useState(false);
  const [reload,setReload]=useState(0);
  const rows=snapshot?.state==='available'?snapshot.rows.filter(row=>String(row.issue).includes(query.trim())):[];
  const format=new Intl.DateTimeFormat(locale,{dateStyle:'short',timeStyle:'medium'});
  useEffect(()=>{
    let active=true;
    const read=()=>window.bridgeDesktop.readLogs().then(value=>{if(active)setSnapshot(value);})
      .catch(()=>{if(active)setSnapshot({state:'unavailable'});});
    void read();
    const timer=setInterval(read,5000);
    return ()=>{active=false;clearInterval(timer);};
  },[reload]);
  async function exportLog() {
    setMessage('');setExporting(true);
    try {const status=await window.bridgeDesktop.exportLogs(locale);
      setMessage(status==='saved'?copy.saved:status==='cancelled'?'':copy.exportFailed);
    }catch{setMessage(copy.exportFailed);}
    finally{setExporting(false);}
  }
  return <main id="logs" data-state={snapshot?'ready':'loading'}>
    <header className="page-header">
      <div><p className="eyebrow">{copy.local}</p><h1>{copy.logs}</h1></div>
      <div className="project-toolbar">
        <button className="icon-button" type="button" onClick={()=>setReload(reload+1)}>{copy.refresh}</button>
        {!document.documentElement.hasAttribute('data-demo') && <button className="refresh" type="button" disabled={exporting||snapshot?.state!=='available'} onClick={()=>void exportLog()}>{copy.export}</button>}
      </div>
    </header>
    <div className="status-line" role="status">{snapshot?message:copy.loading}</div>
    <section className="panel project-panel" aria-labelledby="log-heading">
      <div className="panel-head project-toolbar"><h2 id="log-heading">{copy.event}</h2>
        <input type="search" value={query} onChange={event=>setQuery(event.target.value)} aria-label={copy.filter} placeholder={copy.filter}/>
      </div>
      {rows.length ? <div className="project-table"><table>
        <thead><tr><th scope="col">{copy.time}</th><th scope="col">{copy.issue}</th><th scope="col">{copy.event}</th></tr></thead>
        <tbody>{rows.map((row,index)=><tr key={index}><td><time dateTime={row.time}>{format.format(new Date(row.time))}</time></td>
          <td className="project-id">#{row.issue}</td><td>{copy.statuses[row.status]}</td></tr>)}</tbody>
      </table></div> : snapshot && <p className="panel-message">{snapshot.state==='available'?copy.empty:copy[snapshot.state]}</p>}
    </section>
  </main>;
}

export function Settings({locale,light,mascots,closeToTray,onCloseToTray,queueAlerts,onQueueAlerts,previewAlerts,onPreviewAlerts,onMascots,onLocale,onTheme}:{locale:Locale;light:boolean;mascots:boolean;
  closeToTray:boolean;onCloseToTray:(value:boolean)=>void;onMascots:(value:boolean)=>void;
  queueAlerts:boolean;onQueueAlerts:(value:boolean)=>void;
  previewAlerts:boolean;onPreviewAlerts:(value:boolean)=>void;
  onLocale:(value:Locale)=>void;onTheme:(value:boolean)=>void}) {
  const copy=text[locale];
  const [snapshot,setSnapshot]=useState<SettingsSnapshot|null>();
  const [startupFailed,setStartupFailed]=useState(false);
  useEffect(()=>{void window.bridgeDesktop.readSettings().then(setSnapshot).catch(()=>setSnapshot(null));},[]);
  return <main id="settings" data-state={snapshot===undefined?'loading':'ready'}>
    <header className="page-header"><div><p className="eyebrow">{copy.local}</p><h1>{copy.settings}</h1></div></header>
    <div className="status-line" role="status">{snapshot===undefined?copy.loading:snapshot===null?copy.unavailable:''}</div>
    <section className="panel" aria-labelledby="appearance-heading">
      <div className="panel-head"><h2 id="appearance-heading">{copy.appearance}</h2></div>
      <ul className="processes">
        <li className="process-row"><label className="process-label" htmlFor="setting-language">{copy.language}</label>
          <select className="finance-period process-value" id="setting-language" value={locale}
            onChange={event=>onLocale(event.target.value==='en'?'en':'ru')}>
            <option value="ru">Русский</option><option value="en">English</option>
          </select></li>
        <li className="process-row"><label className="process-label" htmlFor="setting-theme">{copy.theme}</label>
          <select className="finance-period process-value" id="setting-theme" value={light?'light':'dark'}
            onChange={event=>onTheme(event.target.value==='light')}>
            <option value="dark">{copy.dark}</option><option value="light">{copy.light}</option>
          </select></li>
        <li className="process-row"><label className="process-label" htmlFor="setting-mascots">{copy.mascots}</label>
          <input id="setting-mascots" type="checkbox" checked={mascots} onChange={event=>onMascots(event.currentTarget.checked)}/></li>
        {snapshot?.managedRuntime && <li className="process-row"><label className="process-label" htmlFor="setting-close-to-tray">{copy.closeToTray}</label>
          <input id="setting-close-to-tray" type="checkbox" checked={closeToTray} onChange={event=>onCloseToTray(event.currentTarget.checked)}/></li>}
        {snapshot?.managedRuntime && <li className="process-row"><label className="process-label" htmlFor="setting-queue-alerts">{copy.queueAlerts}</label>
          <input id="setting-queue-alerts" type="checkbox" checked={queueAlerts} onChange={event=>onQueueAlerts(event.currentTarget.checked)}/></li>}
        {snapshot?.managedRuntime && <li className="process-row"><label className="process-label" htmlFor="setting-preview-alerts">{copy.previewAlerts}</label>
          <input id="setting-preview-alerts" type="checkbox" checked={previewAlerts} onChange={event=>onPreviewAlerts(event.currentTarget.checked)}/></li>}
      </ul>
    </section>
    {snapshot?.github && <CredentialSettings provider="github" locale={locale} profile={snapshot.github}
      onSaved={async()=>setSnapshot(await window.bridgeDesktop.readSettings())}/>}
    {snapshot?.openrouter && <CredentialSettings provider="openrouter" locale={locale} profile={snapshot.openrouter}
      onSaved={async()=>setSnapshot(await window.bridgeDesktop.readSettings())}/>}
    {snapshot?.budget && <BudgetSettings locale={locale} limits={snapshot.budget}/>}
    {snapshot?.executor && <ExecutorSettings locale={locale} configured={snapshot.executor.configured}
      onSaved={async()=>setSnapshot(await window.bridgeDesktop.readSettings())}/>}
    {snapshot && <section className="panel" aria-labelledby="runtime-heading">
      <div className="panel-head"><h2 id="runtime-heading">{copy.runtime}</h2></div>
      {snapshot.managedRuntime && <RuntimeControls locale={locale} initial={snapshot.managedRuntime}/>}
      <dl className="finance-totals">
        <div><dt>{copy.version}</dt><dd>{snapshot.version}</dd></div>
        {snapshot.msixVersion && <div><dt>{copy.msixVersion}</dt><dd id="msix-version">{snapshot.msixVersion}</dd></div>}
        <div><dt>{copy.paid}</dt><dd>{snapshot.paidExecution?copy.enabled:copy.disabled}</dd></div>
        <div><dt>{copy.sandbox}</dt><dd>{copy.sandboxStates[snapshot.sandbox ?? 'unknown']}</dd></div>
      </dl>
      <p className="panel-message">{copy.sandboxHint}</p>
      {snapshot.windowsStartupTask && <>
        <button type="button" className="refresh" id="open-windows-startup" onClick={async()=>{
          setStartupFailed(false);
          try { setStartupFailed(!await window.bridgeDesktop.openWindowsStartup()); }
          catch { setStartupFailed(true); }
        }}>{copy.startupSettings}</button>
        {startupFailed && <p className="panel-message" role="status">{copy.startupFailed}</p>}
      </>}
    </section>}
  </main>;
}
