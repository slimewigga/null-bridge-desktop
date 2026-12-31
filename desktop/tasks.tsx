import React, { useEffect, useMemo, useState } from 'react';
import { lineDiff } from './line-diff.mjs';

type Attempt = {number:number;model:string;status:string;started:number|null;durationMs:number|null;input:number|null;output:number|null;costUsd?:string};
type Task = {id:string;project:string;file:string;stage:string;number:number|null;attempts?:Attempt[]|null};
export type TaskSnapshot = {state:'available'; rows:Task[]; truncated:boolean}
  | {state:'missing'|'unavailable'};
export type PreviewSnapshot = {state:'available';file:string;before:string;after:string;reviewId:string}
  | {state:'stale'|'unavailable'};
export type ApprovalStatus = 'applied'|'rejected'|'restored'|'cancelled'|'stale'|'busy'|'review_required'|'unavailable';

const text = {
  ru:{title:'Задачи',source:'Локальный журнал',refresh:'Обновить',list:'История задач',
    project:'Проект',file:'Файл',stage:'Этап',detail:'Выбранная задача',id:'ID задачи',
    issue:'Номер GitHub Issue', unknown:'Неизвестный этап', loading:'Читаем журнал…',
    unavailable:'Журнал задач недоступен.', missing:'Журнал задач ещё не создан.',
    empty:'В журнале пока нет задач.', recent:'Показаны 100 последних записей.',
    preview:'Просмотр изменений', before:'Исходный файл', after:'Предложение',
    checking:'Проверяем исходник и разрешения…', stale:'Предпросмотр устарел или доступ изменился.',
    noPreview:'Опубликованный предпросмотр недоступен.', line:'Строка', ending:'Окончание',
    added:'Добавлено', removed:'Удалено', reduced:'Большой блок показан целиком как замена.',
    apply:'Согласовать и применить', reject:'Отклонить', restore:'Восстановить исходник',
    restoreConflict:'Файл или резервная копия изменились, либо восстановление недоступно.',
    applying:'Ожидаем подтверждение или результат…',
    approval:{applied:'Изменение применено. Обновите список задач.',rejected:'Задача отклонена. Файл не изменён.',cancelled:'Действие отменено.',
      stale:'Версия изменилась. Откройте предпросмотр заново.',busy:'Контроллер занят. Повторите после его остановки.',
      restored:'Исходный файл восстановлен. Обновите список задач.',
      review_required:'Требуется ручная проверка состояния файла и задачи.',unavailable:'Откройте предпросмотр заново.'}},
  en:{title:'Tasks',source:'Local history',refresh:'Refresh',list:'Task history',
    project:'Project',file:'File',stage:'Stage',detail:'Selected task',id:'Task ID',
    issue:'GitHub issue number', unknown:'Unknown stage', loading:'Reading history…',
    unavailable:'Task history is unavailable.', missing:'Task history has not been created.',
    empty:'There are no tasks yet.', recent:'Showing the 100 most recent entries.',
    preview:'Preview changes', before:'Original file', after:'Proposal',
    checking:'Checking source and permissions…', stale:'The preview is stale or access has changed.',
    noPreview:'The published preview is unavailable.', line:'Line', ending:'Ending',
    added:'Added', removed:'Removed', reduced:'The large changed block is shown as a replacement.',
    apply:'Approve and apply', reject:'Reject', restore:'Restore original',
    restoreConflict:'The file or backup changed, or restoration is unavailable.',
    applying:'Waiting for confirmation or result…',
    approval:{applied:'Change applied. Refresh the task list.',rejected:'Task rejected. The file was unchanged.',cancelled:'Action cancelled.',
      stale:'The version changed. Open the preview again.',busy:'The controller is busy. Retry when it stops.',
      restored:'Original file restored. Refresh the task list.',
      review_required:'Check the task and file state manually.',unavailable:'Open the preview again.'}}
};

function TaskAction({id,locale,copy,withdraw=false}:{id:string;withdraw?:boolean;locale:keyof typeof text;copy:typeof text[keyof typeof text]}) {
  const [pending,setPending]=useState(false);
  const [result,setResult]=useState<ApprovalStatus>();
  async function restore() {
    setPending(true);
    try { setResult(await (withdraw?window.bridgeDesktop.withdrawTask:window.bridgeDesktop.restoreTask)(id,locale)); }
    catch { setResult('review_required'); }
    finally { setPending(false); }
  }
  return <div className="panel-head project-toolbar">
    <button className="refresh" type="button" disabled={pending||result==='rejected'||result==='restored'||result==='review_required'}
      onClick={()=>void restore()}>{withdraw?(locale==='ru'?'Отозвать задачу':'Withdraw task'):copy.restore}</button>
    <p role="status">{pending?copy.applying:result==='stale'||result==='unavailable'?(withdraw?copy.approval[result]:copy.restoreConflict):
      result?copy.approval[result]:''}</p>
  </div>;
}

function PreviewDiff({snapshot,copy}:{snapshot:Extract<PreviewSnapshot,{state:'available'}>;copy:typeof text[keyof typeof text]}) {
  const {rows,coarse}=useMemo(()=>lineDiff(snapshot.before,snapshot.after),[snapshot]);
  return <>
    {coarse && <p className="panel-message">{copy.reduced}</p>}
    <div className="diff-scroll" role="region" tabIndex={0} aria-label={`${copy.preview} · ${snapshot.file}`}>
      <table className="diff-table">
        <thead><tr><th scope="col">{copy.before}</th><th scope="col">{copy.after}</th>
          <th scope="col">{copy.line}</th><th scope="col">{copy.ending}</th></tr></thead>
        <tbody>{rows.map((row,index)=><tr key={index} data-change={row.kind}>
          <td>{row.before}</td><td>{row.after}</td><td><span className="diff-mark"
            aria-label={row.kind==='add'?copy.added:row.kind==='remove'?copy.removed:undefined}>
            {row.kind==='add'?'+':row.kind==='remove'?'−':' '}</span>{row.text}</td>
          <td>{row.ending}</td>
        </tr>)}</tbody>
      </table>
    </div>
  </>;
}

function TaskPreview({id, locale, copy, mascots}:{id:string;locale:keyof typeof text;copy:typeof text[keyof typeof text];mascots:boolean}) {
  const [snapshot,setSnapshot]=useState<PreviewSnapshot>();
  const [loading,setLoading]=useState(false);
  const [approving,setApproving]=useState(false);
  const [decision,setDecision]=useState<ApprovalStatus>();
  async function open() {
    setSnapshot(undefined);
    setDecision(undefined);
    setLoading(true);
    try { setSnapshot(await window.bridgeDesktop.readPreview(id)); }
    catch { setSnapshot({state:'unavailable'}); }
    finally { setLoading(false); }
  }
  async function decide(action:'approvePreview'|'rejectPreview') {
    if (snapshot?.state!=='available') return;
    setApproving(true);
    try { setDecision(await window.bridgeDesktop[action](id,snapshot.reviewId,locale)); }
    catch { setDecision('review_required'); }
    finally { setApproving(false); }
  }
  return <section className="panel preview-panel" aria-label={copy.preview}>
    <div className="panel-head project-toolbar"><h2>{copy.preview}</h2>
      <button type="button" className="refresh" disabled={loading||approving} onClick={()=>void open()}>
        {snapshot?copy.refresh:copy.preview}</button>
    </div>
    {loading && <p className="panel-message" role="status">{copy.checking}</p>}
    {(snapshot?.state==='stale' || snapshot?.state==='unavailable') && <div className="mascot-empty">
      <p className="panel-message" role="status">{snapshot.state==='stale'?copy.stale:copy.noPreview}</p>
      {mascots && <img className="mascot mascot-glitch" src="mascots/glitch.png" alt="" />}
    </div>}
    {snapshot?.state==='available' && <>
      <PreviewDiff snapshot={snapshot} copy={copy}/>
      {!document.documentElement.hasAttribute('data-demo') && <div className="panel-head project-toolbar">
        <p role="status">{approving?copy.applying:decision?copy.approval[decision]:''}</p>
        <div className="project-toolbar">
          <button type="button" className="icon-button" disabled={approving||!!decision&&decision!=='cancelled'}
            onClick={()=>void decide('rejectPreview')}>{copy.reject}</button>
          <button type="button" className="refresh" disabled={approving||!!decision&&decision!=='cancelled'}
            onClick={()=>void decide('approvePreview')}>{copy.apply}</button>
        </div>
      </div>}
    </>}
  </section>;
}

export function Tasks({locale, phases, mascots, project}:{project:string;locale:keyof typeof text;phases:Record<string,string>;mascots:boolean}) {
  const copy=text[locale];
  const [snapshot,setSnapshot]=useState<TaskSnapshot>();
  const [loading,setLoading]=useState(true);
  const [selectedId,setSelectedId]=useState<string>();
  const [phase,setPhase]=useState('');
  const [query,setQuery]=useState('');
  const tasks=snapshot?.state==='available'?snapshot.rows:[];
  const scoped=tasks.filter(task=>!project || task.project===project);
  const search=query.trim().toLowerCase();
  const rows=scoped.filter(task=>(!phase || task.stage===phase) &&
    [task.id,task.file,task.project].some(value=>value.toLowerCase().includes(search)));
  const ru=locale==='ru';
  const selected=rows.find(task=>task.id===selectedId);
  const stage=(task:Task)=>Object.hasOwn(phases,task.stage)?phases[task.stage]:copy.unknown;

  async function refresh() {
    setLoading(true);
    try { setSnapshot(await window.bridgeDesktop.readTasks(project || undefined)); }
    catch { setSnapshot({state:'unavailable'}); }
    finally { setLoading(false); }
  }
  useEffect(()=>{void refresh()},[]);

  return <main id="tasks" data-state={loading?'loading':snapshot?.state ?? 'unavailable'}>
    <header className="page-header">
      <div><p className="eyebrow">{copy.source}</p><h1>{copy.title}</h1></div>
      <button type="button" className="refresh" disabled={loading} onClick={()=>void refresh()}>
        <span aria-hidden="true">↻</span>{copy.refresh}
      </button>
    </header>
    <div className="status-line" role="status">{loading?copy.loading:
      snapshot?.state==='available'?(snapshot.truncated?copy.recent:''):
        copy[snapshot?.state ?? 'unavailable']}</div>
    <div className="panel-head project-toolbar">
      {project && <a className="panel-link" href="#tasks">{copy.project} · {project} ×</a>}
      <input type="search" aria-label={ru?'Поиск задач':'Search tasks'} placeholder={ru?'ID, файл, проект':'ID, file, project'}
        value={query} onChange={event=>setQuery(event.target.value)} />
      <select aria-label={copy.stage} value={phase} onChange={event=>setPhase(event.target.value)}>
        <option value="">{ru?'Все этапы':'All stages'}</option>
        {Array.from(new Set([...scoped.map(task=>task.stage),phase])).filter(Boolean).map(value=>
          <option key={value} value={value}>{Object.hasOwn(phases,value)?phases[value]:copy.unknown}</option>)}
      </select>
    </div>
    <div className="tasks-layout">
      <section className="panel project-panel" aria-labelledby="task-heading">
        <div className="panel-head"><h2 id="task-heading">{copy.list}</h2></div>
        {rows.length ? <div className="project-table"><table aria-label={copy.list}>
          <thead><tr><th scope="col">{copy.file}</th><th scope="col">{copy.project}</th><th scope="col">{copy.stage}</th></tr></thead>
          <tbody>{rows.map(task=><tr key={task.id} data-selected={task===selected}>
            <th scope="row"><button type="button" className="task-select" aria-pressed={task===selected}
              onClick={()=>setSelectedId(task.id)}>{task.file}</button></th>
            <td className="project-id">{task.project}</td><td>{stage(task)}</td>
          </tr>)}</tbody>
        </table></div> : !loading && snapshot?.state==='available' && <p className="panel-message">{project || phase || search ? (ru?'Нет совпадений среди загруженных задач.':'No matches in loaded tasks.') : copy.empty}</p>}
      </section>
      {selected && <section className="panel task-detail" aria-labelledby="task-detail-heading">
        <div className="panel-head mascot-empty">
          <h2 id="task-detail-heading">{copy.detail}</h2>
          {mascots && (selected.stage==='applied' || selected.stage==='no_changes') &&
            <img className="mascot mascot-byte" src="mascots/byte.png" alt="" />}
        </div>
        <dl>{[[copy.stage,stage(selected)],[copy.project,selected.project],[copy.file,selected.file],
          [copy.issue,selected.number===null?'—':`#${selected.number}`],[copy.id,selected.id]].map(([label,value])=>
          <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
        <h3>{ru?'Попытки выполнения':'Execution attempts'}</h3>
        {selected.attempts?.length ? selected.attempts.map(attempt=><dl key={attempt.number}>
          {[[ru?'Попытка':'Attempt',attempt.number],[ru?'Маршрут':'Route',attempt.model],
            [ru?'Результат':'Result',({running:ru?'В работе':'Running',success:ru?'Успешно':'Success',
              failed:ru?'Ошибка':'Failed'} as Record<string,string>)[attempt.status]??'—'],
            [ru?'Начало':'Started',attempt.started!==null && Number.isFinite(new Date(attempt.started).getTime())
              ?new Date(attempt.started).toLocaleString(locale):'—'],
            [ru?'Длительность, мс':'Duration, ms',attempt.durationMs],
            [ru?'Входные токены':'Input tokens',attempt.input],[ru?'Выходные токены':'Output tokens',attempt.output],
            [ru?'Стоимость USD':'Cost USD',attempt.costUsd??null]]
            .map(([label,value])=><div key={label}><dt>{label}</dt><dd>{value??'—'}</dd></div>)}
        </dl>):<p>{selected.attempts?(ru?'Попыток пока нет.':'No attempts recorded.'):(ru?'Данные недоступны.':'Data unavailable.')}</p>}
        {(selected.stage==='applied' || (selected.stage==='submitted' && document.documentElement.hasAttribute('data-development'))) &&
          <TaskAction withdraw={selected.stage==='submitted'} key={selected.id+selected.stage} id={selected.id} locale={locale} copy={copy}/>}
      </section>}
    </div>
    {!loading && selected?.stage==='previewed' && <TaskPreview key={selected.id} id={selected.id} locale={locale} copy={copy} mascots={mascots}/>}
  </main>;
}
