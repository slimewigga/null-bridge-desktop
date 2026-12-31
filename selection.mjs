export const providers = Object.freeze({
  openrouter: 'OpenRouter',
  aitunnel: 'AITUNNEL',
  polza: 'Polza.ai',
  jflow: 'JFlow / ZeroIQ',
  proxyapi: 'ProxyAPI',
  spookey: 'Spookey',
  crystal: 'Crystal',
  deepseek: 'DeepSeek',
  vsegpt: 'VseGPT',
  groq: 'Groq',
  vercel: 'Vercel AI Gateway',
  together: 'Together AI',
  fireworks: 'Fireworks AI',
  opencode: 'OpenCode Zen / Go',
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  google: 'Google AI Studio',
  ollama: 'Ollama',
  lmstudio: 'LM Studio',
  custom: 'Custom API'
});

const first = 'openrouter/openrouter/free';

// Routes must come from trusted local policy.

export function selectRoutes(job, routes) {
  if (
    job?.budget !== 'free' ||
    typeof job.model !== 'string' ||
    !Array.isArray(routes)
  ) {
    return [];
  }

  const seen = new Set();

  const result = [];

  for (const r of routes) {
    const id = r?.model;

    if (
      typeof id !== 'string' ||
      !/^[a-z0-9-]+\/[\w.-]+(?:\/[\w.-]+)*(?::[\w.-]+)?$/.test(id)
    ) {
      continue;
    }

    if (seen.has(id)) {
      throw Error('DUPLICATE_ROUTE');
    }

    seen.add(id);

    const provider = id.split('/')[0];

    if (!Object.hasOwn(providers, provider)) {
      continue;
    }

    if (
      provider === 'openrouter' &&
      id !== first &&
      !id.endsWith(':free')
    ) {
      continue;
    }

    if (
      job.provider !== undefined &&
      job.provider !== provider
    ) {
      continue;
    }

    if (
      job.model !== 'auto' &&
      job.model !== id
    ) {
      continue;
    }

    if (
      r.enabled !== true ||
      r.allowed !== true ||
      r.verified !== true ||
      r.available !== true ||
      r.price !== 'free'
    ) {
      continue;
    }

    if (
      job.tools !== undefined &&
      job.tools !== false &&
      (
        job.tools !== true ||
        r.tools !== true
      )
    ) {
      continue;
    }

    if (id === first) {
      result.unshift(id);
    } else {
      result.push(id);
    }
  }

  return result.slice(0, 3);
}