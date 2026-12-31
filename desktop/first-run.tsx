import React, { useEffect, useRef, useState } from 'react';
import { SandboxReadiness, type SettingsSnapshot } from './diagnostics';

const copy = {
  ru: {
    welcome:'Попробуйте NULL Bridge',
    intro:'Посмотрите, как задача превращается в предпросмотр изменений в файле.',
    appearance:'Настройте интерфейс',
    language:'Язык', theme:'Тема', light:'Светлая', dark:'Тёмная',
    ready:'Откройте пример задачи',
    sample:'Вы увидите синтетическую задачу и разницу между двумя версиями файла. Рабочие проекты и провайдеры в демо недоступны.',
    previewWelcome:'Добро пожаловать в NULL Bridge',
    previewIntro:'Создавайте локальные проекты и проверяйте, какие файлы доступны для чтения.',
    previewReady:'Добавьте первый проект',
    previewDetail:'В разделе «Проекты» можно создать страницу или импортировать HTML и небольшую папку текстовых файлов. Провайдеры и запуск задач в Preview недоступны.',
    developmentIntro:'Подготовьте рабочую среду для задач и проверки изменений.',
    developmentReady:'Настройте рабочую среду',
    developmentDetail:'В настройках укажите репозиторий GitHub и ключ OpenRouter, проверьте OpenCode и задайте бюджет. Затем добавьте проект в разделе «Проекты». Запуск очереди потребует отдельного подтверждения.',
    developmentFinish:'Открыть настройки',
    back:'Назад', next:'Далее', finish:'Открыть задачи', previewFinish:'Открыть проекты'
  },
  en: {
    welcome:'Try NULL Bridge',
    intro:'See how a task turns into a preview of changes to a file.',
    appearance:'Set up the interface',
    language:'Language', theme:'Theme', light:'Light', dark:'Dark',
    ready:'Open the sample task',
    sample:'You can inspect a sample task and compare two versions of a file. Work projects and providers are unavailable in the demo.',
    previewWelcome:'Welcome to NULL Bridge',
    previewIntro:'Create local projects and check which files are available to read.',
    previewReady:'Add your first project',
    previewDetail:'In Projects, you can create a page or import HTML and a small folder of text files. Provider connections and task execution are unavailable in Preview.',
    developmentIntro:'Set up your workspace to run tasks and review changes.',
    developmentReady:'Set up your workspace',
    developmentDetail:'In Settings, configure your GitHub repository and OpenRouter key, check OpenCode, and set a budget. Then add a project in Projects. Starting the queue requires a separate confirmation.',
    developmentFinish:'Open settings',
    back:'Back', next:'Next', finish:'Open tasks', previewFinish:'Open projects'
  }
};

type Props = {
  step:number; locale:'ru'|'en'; light:boolean; mascots:boolean; mode:'demo'|'preview'|'development';
  onStep:(step:number)=>void; onLocale:(locale:'ru'|'en')=>void;
  onTheme:(light:boolean)=>void; onFinish:()=>void;
};

export function FirstRun({step,locale,light,mascots,mode,onStep,onLocale,onTheme,onFinish}:Props) {
  const text=copy[locale];
  const setup={
    demo:{welcome:text.welcome,intro:text.intro,ready:text.ready,detail:text.sample,finish:text.finish},
    preview:{welcome:text.previewWelcome,intro:text.previewIntro,ready:text.previewReady,detail:text.previewDetail,finish:text.previewFinish},
    development:{welcome:text.previewWelcome,intro:text.developmentIntro,ready:text.developmentReady,detail:text.developmentDetail,finish:text.developmentFinish}
  }[mode];
  const headings=[setup.welcome,text.appearance,setup.ready];
  const checkSandbox=mode!=='demo' && step===2;
  const heading=useRef<HTMLHeadingElement>(null);
  const [sandbox,setSandbox]=useState<SettingsSnapshot['sandbox']|'loading'>('loading');
  useEffect(()=>{ heading.current?.focus(); },[step]);
  useEffect(()=>{
    if (!checkSandbox) return;
    let active=true;
    setSandbox('loading');
    void window.bridgeDesktop.readSettings().then(
      settings=>{if (active) setSandbox(settings.sandbox ?? 'unknown');},
      ()=>{if (active) setSandbox('unknown');}
    );
    return ()=>{active=false;};
  },[checkSandbox]);

  return <main className="first-run">
    <section className="panel first-run-panel" aria-labelledby="first-run-heading" data-step={step}>
      <p className="eyebrow">{document.title}</p>
      <h1 id="first-run-heading" ref={heading} tabIndex={-1}>{headings[step]}</h1>
      {step===0 && <div className="mascot-welcome"><p>{setup.intro}</p>{mascots && <img className="mascot mascot-noll" src="mascots/noll.png" alt="" />}</div>}
      {step===1 && <div className="first-run-options">
        <label>{text.language}
          <select value={locale} onChange={event=>onLocale(event.currentTarget.value==='en'?'en':'ru')}>
            <option value="ru" lang="ru">Русский</option>
            <option value="en" lang="en">English</option>
          </select>
        </label>
        <label>{text.theme}
          <select value={light?'light':'dark'} onChange={event=>onTheme(event.currentTarget.value==='light')}>
            <option value="dark">{text.dark}</option>
            <option value="light">{text.light}</option>
          </select>
        </label>
      </div>}
      {step===2 && <p>{setup.detail}</p>}
      {checkSandbox && <SandboxReadiness locale={locale} state={sandbox}/>}
      <div className="first-run-actions">
        {step>0 && <button className="icon-button" type="button" onClick={()=>onStep(step-1)}>{text.back}</button>}
        <button className="refresh" type="button" onClick={()=>step===2?onFinish():onStep(step+1)}>
          {step===2?setup.finish:text.next}
        </button>
      </div>
    </section>
  </main>;
}
