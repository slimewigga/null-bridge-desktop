import React, { useEffect, useState } from 'react';

const ranges=['day','week','month','all'] as const;
export type FinanceRange=typeof ranges[number];
type Missing={state:'missing'|'unavailable'};
type Model={model:string;attempts:number;input:string|null;output:string|null;inputSamples:number;outputSamples:number};
type Rub={confirmed:string|null;reserved:string|null;task:number;daily:number;monthly:number;
  dailyLeft:string|null;monthlyLeft:string|null};
export type FinanceSnapshot={
  usage:Missing|{state:'available';models:Model[]};
  budget:Missing|{state:'available';rub:Rub;usd:{rows:{model:string;amount:string;budgetCents:number}[];truncated:boolean}};
};

const text={
  ru:{title:'Финансы',source:'Локальный учёт · UTC',time:'Период',refresh:'Обновить',loading:'Читаем журналы…',
    unavailable:'Журнал недоступен.',missing:'Журнал ещё не создан.',error:'Не удалось получить финансовую сводку.',
    range:{day:'Сегодня',week:'Неделя',month:'Месяц',all:'Всё время'},budget:'Бюджет · RUB',confirmed:'Учтено за период',
    reserved:'Текущие резервы',daily:'Остаток на день',monthly:'Остаток на месяц',taskLimit:'Лимит на задачу',
    paidOff:'Платный запуск отключён',usage:'Токены по моделям',model:'Модель',attempts:'Попытки',input:'Вход',output:'Выход',
    unknown:'Стоимость попыток в журнале worker неизвестна.', samples:'Измерено попыток', empty:'За период нет попыток.',
    receipts:'Квитанции OpenRouter · USD',provider:'Сумма провайдера',rounding:'Для бюджета',
    noReceipts:'За период нет подтверждённых квитанций.',recent:'Показаны 20 последних квитанций.'},
  en:{title:'Finance',source:'Local accounting · UTC',time:'Period',refresh:'Refresh',loading:'Reading journals…',
    unavailable:'Journal unavailable.',missing:'The journal has not been created.',error:'Could not read the finance snapshot.',
    range:{day:'Today',week:'Week',month:'Month',all:'All time'},budget:'Budget · RUB',confirmed:'Recorded in period',
    reserved:'Current reserves',daily:'Daily balance',monthly:'Monthly balance',taskLimit:'Per-task limit',
    paidOff:'Paid execution disabled',usage:'Token usage by model',model:'Model',attempts:'Attempts',input:'Input',output:'Output',
    unknown:'Attempt cost is unknown in the worker journal.', samples:'Measured attempts', empty:'No attempts in this period.',
    receipts:'OpenRouter receipts · USD',provider:'Provider amount',rounding:'Budget charge',
    noReceipts:'No confirmed receipts in this period.',recent:'Showing the 20 most recent receipts.'}
};

export function Finance({locale}:{locale:keyof typeof text}) {
  const copy=text[locale];
  const [range,setRange]=useState<FinanceRange>('day');
  const [reload,setReload]=useState(0);
  const [snapshot,setSnapshot]=useState<FinanceSnapshot>();
  const [state,setState]=useState<'loading'|'ready'|'error'>('loading');
  const number=new Intl.NumberFormat(locale);
  const amount=(value:string|number|null,currency:'RUB'|'USD')=>{
    if(value===null)return '—';
    const minor=BigInt(value);
    const format=new Intl.NumberFormat(locale,{style:'currency',currency});
    return format.formatToParts(minor/100n).map(part=>part.type==='fraction'
      ? (minor%100n).toString().padStart(2,'0') : part.value).join('');
  };

  useEffect(()=>{
    let active=true;
    setSnapshot(undefined);
    setState('loading');
    window.bridgeDesktop.readFinance(range).then(value=>{
      if(active){setSnapshot(value);setState('ready');}
    }).catch(()=>{if(active)setState('error');});
    return ()=>{active=false;};
  },[range,reload]);

  const budget=snapshot?.budget, usage=snapshot?.usage;
  return <main id="finance" data-state={state}>
    <header className="page-header">
      <div><p className="eyebrow">{copy.source}</p><h1>{copy.title}</h1></div>
      <div className="project-toolbar">
        <select className="finance-period" aria-label={copy.time} value={range}
          onChange={event=>setRange(event.target.value as FinanceRange)}>
          {ranges.map(value=><option key={value} value={value}>{copy.range[value]}</option>)}
        </select>
        <button className="refresh" type="button" disabled={state==='loading'} onClick={()=>setReload(reload+1)}>{copy.refresh}</button>
      </div>
    </header>
    <div className="status-line" role="status">{state==='loading'?copy.loading:state==='error'?copy.error:''}</div>
    <section className="panel" aria-labelledby="finance-budget">
      <div className="panel-head"><h2 id="finance-budget">{copy.budget}</h2>
        {budget?.state==='available' && <p>{copy.paidOff}</p>}</div>
      {budget?.state==='available'?<dl className="finance-totals">
        {[[copy.confirmed,budget.rub.confirmed],[copy.reserved,budget.rub.reserved],
          [copy.daily,budget.rub.dailyLeft],[copy.monthly,budget.rub.monthlyLeft],[copy.taskLimit,budget.rub.task]]
          .map(([label,value])=><div key={label}><dt>{label}</dt><dd>{amount(value,'RUB')}</dd></div>)}
      </dl>:budget && <p className="panel-message">{copy[budget.state]}</p>}
    </section>
    <section className="panel project-panel" aria-labelledby="finance-usage">
      <div className="panel-head"><h2 id="finance-usage">{copy.usage}</h2>
        {usage?.state==='available' && usage.models.length>0 && <p>{copy.unknown}</p>}</div>
      {usage?.state==='available' ? (usage.models.length ? <div className="project-table"><table>
        <thead><tr>{[copy.model,copy.attempts,copy.input,copy.output].map(label=><th key={label} scope="col">{label}</th>)}</tr></thead>
        <tbody>{usage.models.map(row=><tr key={row.model}>
          <th scope="row" className="project-id">{row.model}</th><td>{number.format(row.attempts)}</td>
          {(['input','output'] as const).map(field=><td key={field}>{row[field]===null?'—':number.format(BigInt(row[field]))}
            {row[`${field}Samples`]<row.attempts && <small className="finance-coverage">
              {copy.samples} {row[`${field}Samples`]}/{row.attempts}</small>}
          </td>)}
        </tr>)}</tbody>
      </table></div>:<p className="panel-message">{copy.empty}</p>) : usage && <p className="panel-message">{copy[usage.state]}</p>}
    </section>
    <section className="panel project-panel" aria-labelledby="finance-receipts">
      <div className="panel-head"><h2 id="finance-receipts">{copy.receipts}</h2>
        {budget?.state==='available' && budget.usd.truncated && <p>{copy.recent}</p>}</div>
      {budget?.state==='available' ? (budget.usd.rows.length ? <div className="project-table"><table>
        <thead><tr>{[copy.model,copy.provider,copy.rounding].map(label=><th key={label} scope="col">{label}</th>)}</tr></thead>
        <tbody>{budget.usd.rows.map((row,index)=><tr key={index}><th scope="row" className="project-id">{row.model}</th>
          <td>{row.amount} USD</td><td>{amount(row.budgetCents,'USD')}</td></tr>)}</tbody>
      </table></div>:<p className="panel-message">{copy.noReceipts}</p>):budget && <p className="panel-message">{copy[budget.state]}</p>}
    </section>
  </main>;
}
