import { catalog } from './cache.mjs';
import { buildTrustedRoutes } from './trusted-routes.mjs';

export function createRouteSource({
  dir,
  allowed,
  discover,
  loadCatalog = catalog
}) {
  let routes = [];
  let expires = 0;

  async function refresh() {
    routes = [];
    expires = 0;

    const started = Date.now();

    const { rows } = await loadCatalog(dir);
    const output = await discover();

    const next = buildTrustedRoutes(
      rows,
      output,
      allowed
    );

    const deadline = started + 60000;

    if (Date.now() >= deadline) {
      throw Error('ROUTE_REFRESH_EXPIRED');
    }

    routes = next;
    expires = deadline;

    return routes.length;
  }

  function getRoutes() {
    if (Date.now() >= expires) {
      return [];
    }

    return routes.map(r => ({ ...r }));
  }

  return { refresh, getRoutes };
}