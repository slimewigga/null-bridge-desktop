const codes = new Set([
  'RATE_LIMIT','INVALID_SCHEMA',
  'AUTH_ERROR',
  'BUDGET_ERROR',
  'PROVIDER_UNAVAILABLE',
  'AI_TIMEOUT'
]);

const fields = [
  'input',
  'output',
  'reasoning',
  'cacheRead',
  'cacheWrite'
];

function tokenCounts(tokens) {
  if (
    !tokens ||
    typeof tokens !== 'object' ||
    Array.isArray(tokens)
  ) {
    return null;
  }

  return Object.fromEntries(
    fields.map(key => {
      const n = tokens[key];

      return [
        key,
        Number.isSafeInteger(n) && n >= 0
          ? n
          : null
      ];
    })
  );
}

export function sumStepTokens(steps) {
  if (!steps.length) return null;
  const totals = Object.fromEntries(fields.map(key => [key, 0]));
  for (const step of steps) {
    const counts = tokenCounts({
      input: step?.input,
      output: step?.output,
      reasoning: step?.reasoning,
      cacheRead: step?.cache?.read,
      cacheWrite: step?.cache?.write
    });
    for (const key of fields) {
      const current = totals[key];
      const next = counts[key];
      totals[key] = current !== null && next !== null && Number.isSafeInteger(current + next)
        ? current + next
        : null;
    }
  }
  return totals;
}

export function summarize(result) {
  const attempts = result.attempts ?? [];

  const lastSuccess = attempts.findLastIndex(
    a => a.status === 'success'
  );

  return attempts.map((attempt, index) => {
    const {
      model,
      code,
      durationMs
    } = attempt;

    const success = attempt.status === 'success';

    const tokens = attempt.tokens ?? (
      index === lastSuccess
        ? result.tokens
        : null
    );

    return {
      number: index + 1,

      model,

      provider: model.split('/', 1)[0],

      actualModel: null,

      status: success
        ? 'success'
        : 'failed',

      code: success
        ? null
        : codes.has(code)
          ? code
          : 'UNKNOWN',

      durationMs:
        Number.isFinite(durationMs) &&
        durationMs >= 0
          ? durationMs
          : null,

      tokens: tokenCounts(tokens),

      cost: null,

      costSource: 'unknown'
    };
  });
}
