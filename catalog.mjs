import { pathToFileURL } from 'node:url';

function minute(n) {
  if (
    !Number.isInteger(n) ||
    n < 0 ||
    n > 2359 ||
    n % 100 > 59
  ) {
    return -1;
  }

  return Math.floor(n / 100) * 60 + n % 100;
}

function classify(id, p) {
  if (
    !p ||
    typeof p !== 'object' ||
    Array.isArray(p) ||
    !Object.hasOwn(p, 'prompt') ||
    !Object.hasOwn(p, 'completion')
  ) {
    return 'unknown';
  }

  const {
    overrides = [],
    ...base
  } = p;

  if (!Array.isArray(overrides)) {
    return 'unknown';
  }

  const values = Object.values(base);

  const seen = new Set();

  const busy = new Uint8Array(1440);

  for (const tier of overrides) {
    if (
      !tier ||
      typeof tier !== 'object' ||
      Array.isArray(tier)
    ) {
      return 'unknown';
    }

    const {
      min_prompt_tokens: limit,
      utc_start,
      utc_end,
      ...rates
    } = tier;

    if (!Object.keys(rates).length) {
      return 'unknown';
    }

    if (
      'utc_start' in tier ||
      'utc_end' in tier
    ) {
      if (
        'min_prompt_tokens' in tier ||
        seen.size
      ) {
        return 'unknown';
      }

      const a = minute(utc_start);
      const b = minute(utc_end);

      if (a < 0 || b < 0 || a === b) {
        return 'unknown';
      }

      for (
        let i = a;
        i !== b;
        i = (i + 1) % 1440
      ) {
        if (busy[i]) {
          return 'unknown';
        }

        busy[i] = 1;
      }

    } else {
      if (
        busy.includes(1) ||
        !Number.isSafeInteger(limit) ||
        limit < 1 ||
        seen.has(limit)
      ) {
        return 'unknown';
      }

      seen.add(limit);
    }

    for (const rate of Object.values(rates)) {
      values.push(rate);
    }
  }

  if (
    !values.every(x =>
      typeof x === 'string' &&
      /^\d+(\.\d+)?$/.test(x)
    )
  ) {
    return 'unknown';
  }

  if (values.some(x => /[1-9]/.test(x))) {
    return 'paid';
  }

  if (Object.hasOwn(p, 'overrides')) {
    return 'unknown';
  }

  return (
    id === 'openrouter/free' ||
    id.endsWith(':free')
  )
    ? 'free'
    : 'unknown';
}

export function parseCatalog(payload) {
  if (
    !Array.isArray(payload?.data) ||
    !payload.data.length
  ) {
    throw Error('EMPTY_CATALOG');
  }

  const seen = new Set();

  return payload.data.map(m => {
    const id = m?.id;

    if (
      typeof id !== 'string' ||
      !id ||
      /[\s\x00-\x1f\x7f]/.test(id)
    ) {
      throw Error('INVALID_MODEL_ID');
    }

    if (seen.has(id)) {
      throw Error('DUPLICATE_MODEL');
    }

    seen.add(id);

    return {
      model: 'openrouter/' + id,

      context:
        Number.isSafeInteger(m.context_length) &&
        m.context_length > 0
          ? m.context_length
          : null,

      tools:
        Array.isArray(m.supported_parameters) &&
        m.supported_parameters.includes('tools'),

      price: classify(id, m.pricing),

      pricing: m.pricing ?? null,

      enabled: false,
      verified: false,
      available: false,
      allowed: false
    };
  });
}

export async function loadCatalog() {
  const res = await fetch(
    'https://openrouter.ai/api/v1/models',
    {
      redirect: 'error',
      signal: AbortSignal.timeout(20000)
    }
  );

  if (!res.ok) {
    throw Error('HTTP ' + res.status);
  }

  return parseCatalog(await res.json());
}

if (
  process.argv[1] &&
  import.meta.url ===
    pathToFileURL(process.argv[1]).href
) {
  const rows = await loadCatalog();

  console.log('TOTAL', rows.length);

  for (const type of [
    'free',
    'paid',
    'unknown'
  ]) {
    console.log(
      type,
      rows.filter(r => r.price === type).length
    );
  }

  console.table(
    rows.filter(r => r.price === 'free'),
    ['model', 'context', 'tools']
  );

  console.log(
    'ENABLED',
    rows.filter(r => r.enabled).length
  );
}