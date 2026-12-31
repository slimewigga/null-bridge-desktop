import React, { useEffect, useState } from 'react';

type RemoteAccess = 'active' | 'inactive' | 'none' | 'unknown';
export type ProjectSnapshot = {
  version:1;
  source:'local-registry';
  rows:{id:string;enabled:boolean;files:{read:number;write:number}|null;readiness:'ready'|'unavailable'|'disabled';readinessReason:'missing'|'size'|'content'|'unsafe'|'unknown'|null;remote:RemoteAccess}[];
};

const text = {
  ru:{
    title:'Проекты', source:'Локальный реестр', refresh:'Обновить', heading:'Зарегистрированные проекты',
    search:'Поиск по ID', project:'Проект', local:'Локальное состояние', read:'Чтение', write:'Запись',
    total:'В реестре', available:'Доступны локально', granted:'Удалённый доступ разрешён',
    remote:'Удалённый доступ', loading:'Читаем реестр проектов…', error:'Локальный реестр недоступен.',
    empty:'В реестре ещё нет проектов.', noMatches:'По этому запросу ничего не найдено.',
    history:'Задачи', files:'Выбрать файлы', create:'Создать проект', import:'Импортировать HTML', importFolder:'Импортировать папку', id:'ID нового проекта', createHelp:'Выберите файлы из одной папки или скопируйте папку целиком. В локальной копии допускается до 32 текстовых файлов UTF-8, до 16 КиБ каждый и до 32 КиБ всего. Удалённый доступ не выдаётся.',
    createResult:{created:'Проект создан.',invalid:'Проверьте ID и имена файлов. Используйте латинские буквы, цифры, дефис или подчёркивание.',exists:'Такой ID или папка уже существует.',limit:'Достигнут предел в 32 проекта.',size:'Превышен лимит размера, количества файлов или вложенности.',content:'Файл содержит неподходящий текст или конфиденциальные данные.',changed:'Файл изменился во время чтения. Повторите импорт.',unavailable:'Не удалось создать проект. Проверьте доступность и имена файлов.'},
    enabled:'Доступен', blocked:'Папка недоступна', disabled:'Отключён',
    readiness:'Проверка файлов', readinessStates:{ready:'Готов к чтению',unavailable:'Проверка не пройдена',disabled:'Отключён'},
    reasons:{missing:'Файл или папка отсутствует',size:'Превышен лимит размера',content:'Неподходящий текст или обнаружены секреты',unsafe:'Небезопасный или изменившийся файл',unknown:'Причина недоступна'},
    grants:{active:'Разрешён политикой',inactive:'Не действует',none:'Не выдан',unknown:'Не удалось проверить'}
  },
  en:{
    title:'Projects', source:'Local registry', refresh:'Refresh', heading:'Registered projects',
    search:'Search by ID', project:'Project', local:'Local status', read:'Read', write:'Write',
    total:'Registered', available:'Available locally', granted:'Remote access granted',
    remote:'Remote access', loading:'Reading the project registry…', error:'The local registry is unavailable.',
    empty:'No projects have been registered.', noMatches:'No projects match your search.',
    history:'Tasks', files:'Choose files', create:'Create project', import:'Import HTML', importFolder:'Import folder', id:'New project ID', createHelp:'Choose files from one folder or copy the entire folder. The local copy can contain up to 32 UTF-8 text files, 16 KiB each and 32 KiB total. Remote access is not granted.',
    createResult:{created:'Project created.',invalid:'Check the ID and filenames. Use Latin letters, digits, hyphens or underscores.',exists:'This ID or folder already exists.',limit:'The 32-project limit has been reached.',size:'The size, file count or nesting limit was exceeded.',content:'A file contains invalid text or sensitive data.',changed:'A file changed while being read. Try importing again.',unavailable:'Could not create the project. Check file availability and names.'},
    enabled:'Available', blocked:'Folder unavailable', disabled:'Disabled',
    readiness:'File check', readinessStates:{ready:'Ready to read',unavailable:'Check failed',disabled:'Disabled'},
    reasons:{missing:'File or folder is missing',size:'Size limit exceeded',content:'Invalid text or sensitive content',unsafe:'Unsafe or changed file',unknown:'Reason unavailable'},
    grants:{active:'Granted by policy',inactive:'Inactive',none:'Not granted',unknown:'Could not verify'}
  }
};

export function Projects({locale}:{locale:keyof typeof text}) {
  const copy = text[locale];
  const [snapshot,setSnapshot] = useState<ProjectSnapshot>();
  const [state,setState] = useState<'loading'|'ready'|'error'>('loading');
  const [query,setQuery] = useState('');
  const [newId,setNewId] = useState('');
  const [creating,setCreating] = useState(false);
  const [result,setResult] = useState<keyof typeof text.ru.createResult>();
  const [accessMessage,setAccessMessage]=useState('');
  async function changeAccess(id:string,grant:boolean) {
    setCreating(true);
    setAccessMessage('');
    try {
      const status=await window.bridgeDesktop.changeProjectAccess({id,grant,locale});
      if (status==='unavailable') throw Error();
      if (status==='updated') await refresh();
    } catch { setAccessMessage(locale==='ru'?'Не удалось изменить доступ.':'Could not change access.'); }
    finally { setCreating(false); }
  }
  const format = new Intl.NumberFormat(locale);
  const rows = snapshot?.rows.filter(project=>project.id.toLowerCase().includes(query.trim().toLowerCase())) ?? [];

  async function refresh() {
    setState('loading');
    try { setSnapshot(await window.bridgeDesktop.readProjects());setState('ready'); }
    catch { setSnapshot(undefined);setState('error'); }
  }
  useEffect(()=>{void refresh()},[]);

  return <main id="projects" data-state={state}>
    <header className="page-header">
      <div><p className="eyebrow">{copy.source}</p><h1>{copy.title}</h1></div>
      <button type="button" className="refresh" disabled={state==='loading'} onClick={()=>void refresh()}>
        <span aria-hidden="true">↻</span>{copy.refresh}
      </button>
    </header>
    <div className="status-line" role="status">{state==='loading'?copy.loading:state==='error'?copy.error:''}</div>
    {accessMessage && <p role="status">{accessMessage}</p>}
    {snapshot && <dl className="project-summary">
      <div><dt>{copy.total}</dt><dd>{format.format(snapshot.rows.length)}</dd></div>
      <div><dt>{copy.available}</dt><dd>{format.format(snapshot.rows.filter(project=>project.files).length)}</dd></div>
      <div><dt>{copy.granted}</dt><dd>{snapshot.rows.some(project=>project.remote==='unknown')?'—':
        format.format(snapshot.rows.filter(project=>project.remote==='active').length)}</dd></div>
    </dl>}
    {document.documentElement.hasAttribute('data-preview') && <section className="panel project-panel">
      <div className="panel-head"><h2>{copy.create}</h2><p>{copy.createHelp}</p></div>
      <form className="panel-head project-toolbar" onSubmit={event=>{
        event.preventDefault(); setCreating(true); setResult(undefined);
        const submitter=(event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
        const action=submitter?.value==='files'?window.bridgeDesktop.importProjectFiles:
          submitter?.value==='folder'?window.bridgeDesktop.importProjectFolder:
          submitter?.value==='import'?window.bridgeDesktop.importProject:window.bridgeDesktop.createProject;
        void action(newId).then(async status=>{
          if(status!=='cancelled') setResult(status);
          if(status==='created') { setNewId(''); await refresh(); }
        }).catch(()=>setResult('unavailable')).finally(()=>setCreating(false));
      }}>
        <label htmlFor="new-project-id">{copy.id}</label>
        <input id="new-project-id" value={newId} onChange={event=>setNewId(event.target.value)} maxLength={48} required />
        <button className="refresh" disabled={creating} type="submit" value="create">{copy.create}</button>
        <button className="icon-button" disabled={creating} type="submit" value="import">{copy.import}</button>
        <button className="icon-button" disabled={creating} type="submit" value="folder">{copy.importFolder}</button>
        <button className="icon-button" disabled={creating} type="submit" value="files">{copy.files}</button>
      </form>
      {result && <p className="panel-message" role="status">{copy.createResult[result]}</p>}
    </section>}
    <section className="panel project-panel" aria-labelledby="project-heading">
      <div className="panel-head project-toolbar">
        <h2 id="project-heading">{copy.heading}</h2>
        <input type="search" value={query} onChange={event=>setQuery(event.target.value)}
          aria-label={copy.search} placeholder={copy.search}/>
      </div>
      {rows.length ? <div className="project-table"><table aria-label={copy.heading}>
        <thead><tr>{[copy.project,copy.local,copy.readiness,copy.read,copy.write,copy.remote].map(label=>
          <th key={label} scope="col">{label}</th>)}</tr></thead>
        <tbody>{rows.map(project=><tr key={project.id}>
          <th scope="row" className="project-id">{project.id}<br/>
            <a className="panel-link" href={'#tasks?project='+encodeURIComponent(project.id)}>{copy.history} →</a></th>
          <td>{!project.enabled?copy.disabled:project.files?copy.enabled:copy.blocked}</td>
          <td>{copy.readinessStates[project.readiness]}{project.readinessReason && <><br/>{copy.reasons[project.readinessReason]}</>}</td>
          <td className="project-count">{project.files?format.format(project.files.read):'—'}</td>
          <td className="project-count">{project.files?format.format(project.files.write):'—'}</td>
          <td><span className="policy-label" data-policy={project.remote}>{copy.grants[project.remote]}</span>
            {document.documentElement.hasAttribute('data-development') && project.remote!=='unknown' &&
              (project.remote!=='none' || project.readiness==='ready') &&
              <button type="button" className="icon-button" disabled={creating}
                onClick={()=>void changeAccess(project.id,project.remote==='none')}>
                {project.remote==='none' ? (locale==='ru'?'Разрешить':'Grant') : (locale==='ru'?'Отозвать':'Revoke')}
              </button>}</td>
        </tr>)}</tbody>
      </table></div> : state==='ready' &&
        <p className="panel-message">{snapshot?.rows.length?copy.noMatches:copy.empty}</p>}
    </section>
  </main>;
}
