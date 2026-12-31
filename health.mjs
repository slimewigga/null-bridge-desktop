const number = n =>
  Number.isSafeInteger(n) && n >= 0
    ? n
    : null;

export function inspectProbe(stdout, exitCode) {
  let answer = '';

  let finish = null;

  let session;

  let started = false;

  for (const line of stdout.split(/\r?\n/)) {
    if (!line.trim()) continue;

    let e;

    try {
      e = JSON.parse(line);
    } catch {
      return {
        status: 'INVALID_JSON'
      };
    }

    if (
      e?.type === 'retry' ||
      e?.type === 'error'
    ) {
      const http = e.error?.status;

      const status =
        http === 429
          ? 'RATE_LIMIT'
          : [401, 403].includes(http)
            ? 'AUTH_ERROR'
            : http === 402
              ? 'BUDGET_ERROR'
              : e.type === 'retry'
                ? 'RETRY'
                : 'ERROR';

      return {
        status,

        retryAfterMs: number(
          e.retryAfterMs
        )
      };
    }

    if (/^tool|^permission/.test(e?.type)) {
      return {
        status: 'TOOL_EVENT'
      };
    }

    if (e?.sessionID) {
      session ??= e.sessionID;

      if (session !== e.sessionID) {
        return {
          status: 'MIXED_SESSION'
        };
      }
    }

    if (finish) {
      return {
        status: 'EXTRA_EVENT'
      };
    }

    if (
      e?.type === 'step_start' &&
      !started &&
      !answer
    ) {
      started = true;

    } else if (
      e?.type === 'text' &&
      typeof e.part?.text === 'string'
    ) {
      answer += e.part.text;

    } else if (
      e?.type === 'step_finish' &&
      e.part?.reason === 'stop'
    ) {
      finish = e.part;

    } else {
      return {
        status: 'UNEXPECTED_EVENT'
      };
    }
  }

  if (exitCode !== 0 || !finish) {
    return {
      status: 'INCOMPLETE'
    };
  }

  if (
    answer.trim() !== 'NULL_BRIDGE_HEALTH_OK'
  ) {
    return {
      status: 'WRONG_ANSWER'
    };
  }

  const t = finish.tokens;

  return {
    status: 'OK',

    tokens: t
      ? {
          input: number(t.input),

          output: number(t.output),

          reasoning: number(t.reasoning),

          cacheRead: number(
            t.cache?.read
          ),

          cacheWrite: number(
            t.cache?.write
          )
        }
      : null,

    cost: null
  };
}