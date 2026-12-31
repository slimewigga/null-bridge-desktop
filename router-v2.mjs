import { selectHealthyRoutes } from './smart-router.mjs';

export function createRouterV2(config, dependencies) {
  const routing = config?.routing;
  const health = dependencies?.health;
  const getRoutes = dependencies?.getRoutes;

  if (
    !routing ||
    !Array.isArray(routing.tiers?.free) ||
    typeof health?.get !== 'function' ||
    typeof getRoutes !== 'function'
  ) {
    throw Error('INVALID_ROUTER_CONFIG');
  }

  const allowed = new Set(routing.tiers.free);

  if (!allowed.size) {
    throw Error('NO_FREE_MODELS');
  }

  for (const model of allowed) {
    if (
      typeof model !== 'string' ||
      !(
        model === 'openrouter/openrouter/free' ||
        /^openrouter\/[\w.-]+\/[\w.-]+:free$/.test(model) ||
        /^opencode\/[\w.-]+-free$/.test(model)
      )
    ) {
      throw Error('UNSAFE_FREE_MODEL');
    }
  }

  const maxAttempts = Math.max(
    1,
    Math.min(
      3,
      Math.floor(Number(routing.maxAttempts) || 1)
    )
  );

  function candidates(job) {
    const budget = job.budget ?? routing.defaultTier;
    const model = job.model ?? 'auto';

    if (budget !== 'free') {
      throw Error('PAID_EXECUTION_DISABLED');
    }

    if (model !== 'auto' && !allowed.has(model)) {
      throw Error('MODEL_NOT_ALLOWED');
    }

    const routes = getRoutes();

    if (!Array.isArray(routes)) {
      throw Error('INVALID_ROUTES');
    }

    return selectHealthyRoutes(
      { ...job, budget, model },
      routes.filter(r => allowed.has(r?.model)),
      health
    ).slice(0, maxAttempts);
  }

  function retryable(error) {
    return [
      'RATE_LIMIT',
      'PROVIDER_UNAVAILABLE',
      'AI_TIMEOUT'
    ].includes(error?.code);
  }

  async function execute(job, runner) {
    const attempts = [];
    const models = candidates(job);

    if (!models.length) {
      return {
        error: 'NO_HEALTHY_MODELS',
        attempts
      };
    }

    for (const model of models) {
      if (!candidates({ ...job, model }).includes(model)) {
        continue;
      }

      const started = Date.now();

      try {
        const result = await runner({
          ...job,
          model
        });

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

        if (!retryable(error)) break;
      }
    }

    return {
      error: 'No model completed the task',
      attempts
    };
  }

  return { candidates, execute };
}