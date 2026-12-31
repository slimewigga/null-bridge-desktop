export function normalizePricing(row) {
  const unknown = { status: 'unknown', executable: false };

  if (!row || typeof row.model !== 'string')
    return unknown;

  const p = row.pricing;

  if (!p || typeof p !== 'object' ||
      Array.isArray(p) ||
      Object.hasOwn(p, 'overrides'))
    return unknown;

  const keys = Object.keys(p);

  if (!keys.includes('prompt') ||
      !keys.includes('completion'))
    return unknown;

  if (!Object.values(p).every(v =>
    typeof v === 'string' &&
    /^\d+(\.\d+)?$/.test(v) &&
    Number.isFinite(Number(v))))
    return unknown;

  const extraFees = keys.filter(k =>
    !['prompt', 'completion'].includes(k) &&
    /[1-9]/.test(p[k]));

  return {
    model: row.model,
    status: 'known',
    currency: 'USD',
    inputPerMillion: Number(p.prompt) * 1000000,
    outputPerMillion: Number(p.completion) * 1000000,
    extraFees,
    executable: false
  };
}

function centsPerTokenLimit(rate, tokens) {
  const [whole, fraction=''] = rate.split('.');
  const numerator = BigInt(whole + fraction) * BigInt(tokens) * 100n;
  const denominator = 10n ** BigInt(fraction.length);
  return (numerator + denominator - 1n) / denominator;
}

const positiveInteger = value => Number.isSafeInteger(value) && value > 0;

// The caller supplies verified pricing and the caps enforced at the provider.
// Each attempt (including the first) gets the full input and output allowance.
export function quoteMaxCost(tariff, request, now = Date.now()) {
  const { model, maxInputTokens, maxOutputTokens, maxAttempts } = request ?? {};
  if (typeof model !== 'string' || !model.trim() ||
      ![maxInputTokens,maxOutputTokens,maxAttempts].every(positiveInteger))
    return {ok:false,error:'INVALID_REQUEST_LIMITS'};

  const { verifiedAt, expiresAt, source, currency } = tariff ?? {};
  if (tariff?.model !== model || currency !== 'USD' ||
      ![verifiedAt,expiresAt,now].every(n => Number.isSafeInteger(n) && n >= 0) ||
      verifiedAt > now || now >= expiresAt ||
      typeof source !== 'string' || !URL.canParse(source))
    return {ok:false,error:'UNVERIFIED_TARIFF'};
  const sourceUrl = new URL(source);
  if (sourceUrl.protocol !== 'https:' || sourceUrl.username || sourceUrl.password || sourceUrl.search)
    return {ok:false,error:'UNVERIFIED_TARIFF'};

  const pricing = normalizePricing(tariff);
  if (pricing.status !== 'known' || pricing.extraFees.length)
    return {ok:false,error:'UNSUPPORTED_PRICING'};
  const { prompt, completion } = tariff.pricing;
  if (prompt.length > 64 || completion.length > 64)
    return {ok:false,error:'UNSUPPORTED_PRICING'};

  // Round each component up to a cent per attempt to keep the bound conservative.
  const perAttempt = centsPerTokenLimit(prompt,maxInputTokens) +
    centsPerTokenLimit(completion,maxOutputTokens);
  const maximum = perAttempt * BigInt(maxAttempts);
  if (maximum > BigInt(Number.MAX_SAFE_INTEGER))
    return {ok:false,error:'COST_LIMIT_OVERFLOW'};

  return {
    ok:true, model, currency:'USD', unit:'cent', amount:Number(maximum),
    maxInputTokens, maxOutputTokens, maxAttempts, source:sourceUrl.href, verifiedAt, expiresAt
  };
}

// Capabilities come from the trusted adapter, never a task or catalog document.
export function quoteAdapterCost(tariff, request, adapter, now = Date.now()) {
  if (!adapter || adapter.enforcesTokenLimits !== true || adapter.model !== request?.model ||
      ![adapter.maxInputTokens,adapter.maxOutputTokens,adapter.contextTokens,adapter.maxAttempts]
        .every(positiveInteger)) return {ok:false,error:'UNSUPPORTED_ADAPTER_LIMITS'};

  const quote = quoteMaxCost(tariff,request,now);
  if (!quote.ok) return quote;
  if (quote.maxInputTokens > adapter.maxInputTokens ||
      quote.maxOutputTokens > adapter.maxOutputTokens ||
      quote.maxAttempts > adapter.maxAttempts ||
      quote.maxInputTokens > adapter.contextTokens - quote.maxOutputTokens)
    return {ok:false,error:'ADAPTER_LIMIT_EXCEEDED'};
  return quote;
}
