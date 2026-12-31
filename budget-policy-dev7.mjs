
export function checkProfile(p) {
  if (p?.currency !== 'RUB' || p.unit !== 'kopeck' ||
      p.paidExecutionEnabled !== false ||
      ![p.task,p.daily,p.monthly].every(n =>
        Number.isSafeInteger(n) && n >= 0) ||
      p.task > p.daily || p.daily > p.monthly)
    throw Error('INVALID_FREE_BUDGET_PROFILE');
  return p;
}

export function reserveFreeJob(ledger, profile, repo, id, job, models) {
  checkProfile(profile);
  if (job?.budget !== 'free' || job.mode !== 'text' ||
      job.project !== 'sandbox' ||
      !Number.isSafeInteger(id) || id < 1)
    return {ok:false,error:'BUDGET_BLOCKED'};
  if (!Array.isArray(models) || !models.length)
    return {ok:false,error:'NO_HEALTHY_MODELS'};
  if (!models.every(m => typeof m === 'string' &&
    (m === 'openrouter/openrouter/free' ||
     /^openrouter\/[\w.-]+\/[\w.-]+:free$/.test(m))))
    return {ok:false,error:'UNVERIFIED_TARIFF'};
  const reservationId = repo + ':' + id;
  const project = profile.projects === undefined ? null : job.project;
  if (!ledger.reserveForAttempts(reservationId, 0, project, 3))
    return {ok:false,error:'BUDGET_RESERVATION_BLOCKED'};
  if (!ledger.markUncertain(reservationId))
    return {ok:false,error:'BUDGET_RESERVATION_BLOCKED'};
  return {ok:true,reservationId,policy:{
    currency:'RUB',unit:'kopeck',reserved:0,
    paidExecution:false,paidFallback:false,
    actualCost:null,costSource:'unknown'
  }};
}

export function trackBudgetAttempts(ledger, reservationId, runner) {
  let number = 0;
  return async job => {
    number += 1;
    if (!ledger.beginAttempt(reservationId, number))
      throw Error('BUDGET_ATTEMPT_BLOCKED');
    return runner(job, generation =>
      ledger.bindOpenRouterGeneration(reservationId, number, generation));
  };
}

export function attachGenerationChannel(child, save, fail) {
  let saved = false;
  child.on('message', message => {
    try {
      if (saved || message?.type !== 'generation' ||
          save(message.generation) !== true) throw Error('GENERATION_NOT_SAVED');
      saved = true;
      child.send({type:'generation-saved'}, error => {
        if (error) fail(Error('GENERATION_ACK_FAILED'));
      });
    } catch {
      fail(Error('GENERATION_NOT_SAVED'));
    }
  });
  return () => saved;
}
