import React, { useEffect, useState } from 'react';

type State = 'fresh'|'stale'|'missing'|'unavailable';
type Health = 'ok'|'expired'|'running'|'failed'|'unknown';
export type ModelsSnapshot = {
  paidExecution:boolean; catalog:{state:State;time:number|null};
  rows:{id:string;tier:'free'|'eco'|'pro';brokerSupported:boolean;health:Health;
    catalogPrice:'free'|'paid'|'unknown';inputUsd:number|null;outputUsd:number|null;context:number|null}[];
};

const text={
  ru:{title:'Модели и провайдеры',source:'Локальная конфигурация',refresh:'Обновить',
    loading:'Читаем конфигурацию и журнал проверок…',error:'Не удалось прочитать конфигурацию моделей.',
    catalog:'Каталог OpenRouter', routes:'Настроенные маршруты',model:'Модель',tier:'Уровень',broker:'Брокер',
    probe:'Последняя проверка',price:'Каталог',rates:'USD за 1 млн токенов',context:'Контекст',
    input:'Вход',output:'Выход',supported:'Поддерживается',unsupported:'Не поддерживается',
    paidOff:'Платное выполнение отключено.',empty:'Список моделей пуст.',
    cache:{fresh:'Кэш в пределах срока',stale:'Кэш устарел',missing:'Кэш ещё не создан',unavailable:'Кэш недоступен'},
    health:{ok:'Успешна, срок действует',expired:'Срок истёк',running:'Записана как запущенная',failed:'Ошибка',unknown:'Нет данных'},
    priceValue:{free:'Бесплатная',paid:'Платная',unknown:'Неизвестна'}},
  en:{title:'Models & Providers',source:'Local configuration',refresh:'Refresh',
    loading:'Reading configuration and health records…',error:'Model configuration could not be read.',
    catalog:'OpenRouter catalog',routes:'Configured routes',model:'Model',tier:'Tier',broker:'Broker',
    probe:'Last check',price:'Catalog',rates:'USD per million tokens',context:'Context',
    input:'Input',output:'Output',supported:'Supported',unsupported:'Unsupported',
    paidOff:'Paid execution is disabled.',empty:'No models are configured.',
    cache:{fresh:'Cache within expiry',stale:'Cache expired',missing:'No cache yet',unavailable:'Cache unavailable'},
    health:{ok:'Passed, still current',expired:'Expired',running:'Recorded as running',failed:'Failed',unknown:'No data'},
    priceValue:{free:'Free',paid:'Paid',unknown:'Unknown'}}
};

export function Models({locale}:{locale:keyof typeof text}) {
  const copy=text[locale];
  const [snapshot,setSnapshot]=useState<ModelsSnapshot>();
  const [state,setState]=useState<'loading'|'ready'|'error'>('loading');
  const number=new Intl.NumberFormat(locale,{maximumSignificantDigits:6});

  async function refresh() {
    setState('loading');setSnapshot(undefined);
    try { setSnapshot(await window.bridgeDesktop.readModels());setState('ready'); }
    catch { setState('error'); }
  }
  useEffect(()=>{void refresh()},[]);

  return <main id="models" data-state={state}>
    <header className="page-header">
      <div><p className="eyebrow">{copy.source}</p><h1>{copy.title}</h1></div>
      <button className="refresh" type="button" disabled={state==='loading'} onClick={()=>void refresh()}>{copy.refresh}</button>
    </header>
    <div className="status-line" role="status">{state==='loading'?copy.loading:state==='error'?copy.error:
      snapshot && !snapshot.paidExecution?copy.paidOff:''}</div>
    {snapshot && <section className="panel project-panel" aria-labelledby="model-routes">
      <div className="panel-head"><h2 id="model-routes">{copy.routes}</h2>
        <p>{copy.catalog} · {copy.cache[snapshot.catalog.state]}
          {snapshot.catalog.time!==null && <> · <time dateTime={new Date(snapshot.catalog.time).toISOString()}>
            {new Intl.DateTimeFormat(locale,{dateStyle:'medium',timeStyle:'short'}).format(snapshot.catalog.time)}
          </time></>}
        </p>
      </div>
      {snapshot.rows.length?<div className="project-table"><table>
        <thead><tr>{[copy.model,copy.tier,copy.broker,copy.probe,copy.price,copy.rates,copy.context]
          .map(label=><th key={label} scope="col">{label}</th>)}</tr></thead>
        <tbody>{snapshot.rows.map(row=><tr key={row.id}>
          <th className="project-id" scope="row">{row.id}</th><td>{row.tier}</td>
          <td><span className="policy-label" data-policy={row.brokerSupported?'active':'none'}>
            {row.brokerSupported?copy.supported:copy.unsupported}</span></td>
          <td>{copy.health[row.health]}</td><td>{copy.priceValue[row.catalogPrice]}</td>
          <td>{row.inputUsd===null||row.outputUsd===null?'—':<>
            <div>{copy.input} {number.format(row.inputUsd)}</div><div>{copy.output} {number.format(row.outputUsd)}</div>
          </>}</td>
          <td>{row.context===null?'—':number.format(row.context)}</td>
        </tr>)}</tbody>
      </table></div>:<p className="panel-message">{copy.empty}</p>}
    </section>}
  </main>;
}
