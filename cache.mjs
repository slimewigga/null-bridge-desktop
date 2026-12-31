import {
  mkdirSync,
  readFileSync,
  writeFileSync,
  renameSync,
  rmSync
} from 'node:fs';

import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';

import { parseCatalog } from './catalog.mjs';

export const CATALOG_TTL_MS = 21600000;

async function download() {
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

  return res.json();
}

export async function catalog(
  dir,
  fetchData = download,
  now = Date.now()
) {
  mkdirSync(dir, {
    recursive: true
  });

  const file = join(
    dir,
    'openrouter-v1.json'
  );

  try {
    const saved = JSON.parse(
      readFileSync(file, 'utf8')
    );

    const age = now - saved.time;

    if (
      Number.isSafeInteger(saved.time) &&
      age >= 0 &&
      age < CATALOG_TTL_MS
    ) {
      return {
        source: 'cache',
        rows: parseCatalog(saved.payload)
      };
    }
  } catch (e) {
    if (e.code && e.code !== 'ENOENT') {
      throw e;
    }
  }

  const payload = await fetchData();

  const rows = parseCatalog(payload);

  const tmp = file + '.' + randomUUID();

  try {
    writeFileSync(
      tmp,
      JSON.stringify({
        time: now,
        payload
      }),
      { flag: 'wx' }
    );

    renameSync(tmp, file);

  } finally {
    rmSync(tmp, {
      force: true
    });
  }

  return {
    source: 'network',
    rows
  };
}

function reason(p) {
  if (
    !p ||
    p.prompt == null ||
    p.completion == null
  ) {
    return 'missing';
  }

  for (const v of Object.values(p)) {
    if (typeof v !== 'string') {
      return 'non-string';
    }

    if (v.startsWith('-')) {
      return 'negative';
    }

    if (/e[+-]?\d+$/i.test(v)) {
      return 'exponent';
    }

    if (!/^\d+(\.\d+)?$/.test(v)) {
      return 'other-format';
    }
  }

  return 'zero-without-free-id';
}

if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href ===
    import.meta.url
) {
  const dir = join(
    process.env.LOCALAPPDATA,
    'NULL-Bridge'
  );

  const { source, rows } = await catalog(dir);

  const unknown = rows.filter(
    r => r.price === 'unknown'
  );

  const aliases = rows.filter(
    r =>
      r.price === 'free' &&
      r.model.includes('/~')
  );

  console.log('SOURCE', source, 'TOTAL', rows.length);

  const counts = {};

  for (const row of unknown) {
    const key = reason(row.pricing);

    counts[key] = (counts[key] ?? 0) + 1;
  }

  console.log(
    'UNKNOWN',
    unknown.length,
    counts
  );

  console.log(
    'FREE WITH ~',
    aliases.map(r => r.model)
  );

  console.log(
    'ENABLED',
    rows.filter(r => r.enabled).length
  );
}
