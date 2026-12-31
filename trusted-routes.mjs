import { compare } from './sync.mjs';

export function buildTrustedRoutes(
  rows,
  cliOutput,
  allowed
) {
  if (
    !Array.isArray(rows) ||
    !Array.isArray(allowed) ||
    typeof cliOutput !== 'string' ||
    !cliOutput.trim()
  ) {
    throw Error('INVALID_ROUTE_SOURCE');
  }

  const permitted = new Set(allowed);
  const seen = new Set();

  for (const row of rows) {
    if (seen.has(row.model)) {
      throw Error('DUPLICATE_CATALOG_MODEL');
    }

    seen.add(row.model);
  }

  const { free } = compare(rows, cliOutput);

  return free
    .filter(r =>
      r.listed === true &&
      r.alias === false &&
      permitted.has(r.model) &&
      (
        r.model === 'openrouter/openrouter/free' ||
        /^openrouter\/[\w.-]+\/[\w.-]+:free$/.test(r.model)
      )
    )
    .map(r => ({
      model: r.model,
      enabled: true,
      allowed: true,
      verified: true,
      available: false,
      price: 'free',
      tools: r.tools === true
    }));
}