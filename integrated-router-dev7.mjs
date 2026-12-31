
import { createRouterV2 } from './router-v2.mjs';
import { planRoutes } from './dev6/router-v3.mjs';
import { providerInfo } from './dev6/providers.mjs';

export function createIntegratedRouter(config, deps) {
  const legacy = createRouterV2(config, deps);

  function candidates(job) {
    if ((job.budget ?? 'free') !== 'free')
      throw Error('PAID_EXECUTION_DISABLED');

    const ids = new Set(legacy.candidates(job));

    const routes = deps.getRoutes()
      .filter(r => ids.has(r.model))
      .map(r => ({
        ...r,
        provider: r.model.split('/')[0],
        type: providerInfo(r.model.split('/')[0]).type,
        available: true
      }));

    const plans = planRoutes(
      { ...job, budget: 'free', model: job.model ?? 'auto' },
      routes,
      { allowPaidFallback: false }
    );

    const planned = new Set(plans.map(p => p.model));

    return [...ids].filter(id => planned.has(id));
  }

  async function execute(job, runner) {
    const attempts = [];

    for (const model of candidates(job)) {
      if (!candidates({ ...job, model }).includes(model))
        continue;

      const started = Date.now();

      try {
        const result = await runner({ ...job, model });

        attempts.push({
          model,
          status: 'success',
          durationMs: Date.now() - started
        });

        return { ...result, attempts };
      } catch (error) {
        attempts.push({
          model,
          status: 'failed',
          code: error?.code || 'UNKNOWN',
          durationMs: Date.now() - started
        });

        if(attempts.length>=3 || !(error?.code==='RATE_LIMIT'||(error?.code==='INVALID_SCHEMA'&&job.model==='auto'&&job.budget==='free'&&attempts.length===1)))break;
      }
    }

    return {
      error: attempts.length
        ? 'No model completed the task'
        : 'NO_HEALTHY_MODELS',
      attempts
    };
  }

  return { candidates, execute };
}
