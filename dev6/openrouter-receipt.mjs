const endpoint = 'https://openrouter.ai/api/v1/generation';
const maxBytes = 65536;
const validId = value => typeof value === 'string' && /^gen-[a-zA-Z0-9_-]{1,100}$/.test(value);
const validModel = value => typeof value === 'string' &&
  /^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.:-]+$/.test(value);
const unknown = reason => ({ok:false, reason});

export const isOpenRouterGeneration = value => validId(value?.id) && validModel(value?.model);

export function openRouterBudgetCents(source) {
  if (typeof source !== 'string' || source.length > 128) return null;
  const parsed = /^(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(source);
  if (!parsed) return null;
  const [, whole, fraction='', exponent='0'] = parsed;
  const shift = Number(exponent) - fraction.length + 2;
  if (!Number.isSafeInteger(shift) || Math.abs(shift) > 400) return null;
  const coefficient = BigInt(whole + fraction);
  const scale = 10n ** BigInt(Math.abs(shift));
  const cents = shift >= 0 ? coefficient * scale : (coefficient + scale - 1n) / scale;
  return cents <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(cents) : null;
}

// Invoke only from a separately authorized host-side reconciliation path.
export async function readOpenRouterReceipt(expected, key, request) {
  if (!isOpenRouterGeneration(expected) ||
      !/^[\x21-\x7e]{1,512}$/.test(typeof key === 'string' ? key : '') ||
      typeof request !== 'function') return unknown('INVALID_LOOKUP');

  const {id,model} = expected;
  const url = new URL(endpoint);
  url.searchParams.set('id',id);
  let raw;
  try {
    const response = await request(url,{
      method:'GET', redirect:'error', signal:AbortSignal.timeout(10000),
      headers:{Accept:'application/json',Authorization:`Bearer ${key}`}
    });
    if (!response.ok || !response.body ||
        !/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') ?? ''))
      return unknown('LOOKUP_UNAVAILABLE');
    let bytes = 0;
    const chunks = [];
    for await (const chunk of response.body) {
      bytes += chunk.byteLength;
      if (bytes > maxBytes) return unknown('RESPONSE_LIMIT');
      chunks.push(chunk);
    }
    raw = new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks));
  } catch {
    return unknown('LOOKUP_UNAVAILABLE');
  }

  let data;
  try {
    // Keep the provider's JSON number lexeme, avoiding binary float rounding or underflow.
    data = JSON.parse(raw,(field,value,context)=>field === 'total_cost'
      ? (typeof value === 'number' ? context.source : null)
      : value)?.data;
  } catch {
    return unknown('INVALID_RECEIPT');
  }
  if (data?.id !== id || data?.model !== model) return unknown('RECEIPT_MISMATCH');
  if (data.is_byok !== false) return unknown('UPSTREAM_COST_UNKNOWN');
  if (data.cancelled !== true &&
      (typeof data.finish_reason !== 'string' || !data.finish_reason.trim()))
    return unknown('GENERATION_INCOMPLETE');
  const budgetChargeCents = openRouterBudgetCents(data.total_cost);
  if (budgetChargeCents === null) return unknown('INVALID_COST');
  return {
    ok:true, reference:`openrouter:${id}`, currency:'USD', unit:'cent',
    reportedUsd:data.total_cost, budgetChargeCents
  };
}

export async function reconcileOpenRouterAttempt(ledger, job, number, key, request) {
  if (ledger.currency !== 'USD' || ledger.unit !== 'cent') return unknown('BUDGET_CURRENCY_MISMATCH');
  const generation = ledger.openRouterGeneration(job, number);
  if (!generation) return unknown('GENERATION_UNBOUND');
  const receipt = await readOpenRouterReceipt(generation,key,request);
  if (!receipt.ok) return receipt;
  return ledger.recordAttempt(job,number,receipt.reference,receipt.budgetChargeCents,receipt.reportedUsd)
    ? receipt
    : unknown('RECEIPT_CONFLICT');
}
