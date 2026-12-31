export function applyAvailability(
  routes,
  health,
  now = Date.now()
) {
  if (!Array.isArray(routes)) {
    throw Error('INVALID_ROUTES');
  }

  return routes.map(route => {
    const record = health.get(route.model);

    const available =
      record?.status === 'OK' &&
      Number.isSafeInteger(record.until_ms) &&
      record.until_ms > now;

    return {
      ...route,
      available
    };
  });
}