export function planRoutes(job, routes, policy) {
  if (!['free', 'eco', 'pro', 'local'].includes(job.budget))
    throw Error('INVALID_TIER');

  if (!Array.isArray(routes))
    throw Error('INVALID_ROUTES');

  return routes.filter(r =>
    r.enabled === true &&
    r.allowed === true &&
    r.verified === true &&
    r.available === true &&
    (job.model === 'auto' || job.model === r.model) &&
    (!job.provider || job.provider === r.provider) &&
    (job.budget === 'local'
      ? r.type === 'local'
      : job.budget === 'free'
        ? r.price === 'free'
        : r.tier === job.budget)
  ).map(r => ({
    model: r.model,
    provider: r.provider,
    executable: false,
    requiresBudget: r.price !== 'free' && r.type !== 'local',
    paidFallbackAllowed: policy.allowPaidFallback === true
  }));
}
