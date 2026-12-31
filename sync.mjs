import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { stripVTControlCharacters } from 'node:util';

import { catalog } from './cache.mjs';

export function compare(rows, stdout) {
  const ids = new Set(
    stripVTControlCharacters(stdout)
      .split(/\r?\n/)
      .map(s => s.trim())
      .filter(s =>
        /^openrouter\/[^\s]+$/.test(s)
      )
  );

  const known = new Set(
    rows.map(r => r.model)
  );

  const matched = [...ids].filter(
    id => known.has(id)
  ).length;

  const free = rows
    .filter(r => r.price === 'free')
    .map(r => ({
      model: r.model,
      listed: ids.has(r.model),
      tools: r.tools,
      alias: r.model.includes('/~')
    }));

  return {
    total: ids.size,
    matched,
    extra: ids.size - matched,
    free
  };
}

if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href ===
    import.meta.url
) {
  const text = readFileSync(0, 'utf8');

  if (!text.trim()) {
    throw Error('EMPTY_CLI_OUTPUT');
  }

  const dir = join(
    process.env.LOCALAPPDATA,
    'NULL-Bridge'
  );

  const {
    rows,
    source
  } = await catalog(dir);

  const {
    total,
    matched,
    extra,
    free
  } = compare(rows, text);

  console.log(
    'CATALOG',
    source,
    rows.length
  );

  console.log(
    'CLI OPENROUTER',
    total,
    'MATCHED',
    matched,
    'EXTRA',
    extra
  );

  console.log(
    'FREE LISTED',
    free.filter(r => r.listed).length,
    '/',
    free.length
  );

  console.table(free);

  console.log(
    'ENABLED',
    rows.filter(r => r.enabled).length
  );
}