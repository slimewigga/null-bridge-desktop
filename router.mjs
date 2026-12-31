
export function createRouter(config) {
  const routing = config.routing;

  if (!routing || !routing.tiers) {
    throw new Error("Invalid routing configuration");
  }

  
const freeModels = new Set(
  routing.tiers.free || []
);

function isFreeModel(model) {
  if (typeof model !== "string") return false;

  return (
    model === "openrouter/openrouter/free" ||
    /^openrouter\/[\w.-]+\/[\w.-]+:free$/.test(model) ||
    /^opencode\/[\w.-]+-free$/.test(model)
  );
}

if (!freeModels.size) {
  throw new Error("No free models configured");
}

for (const model of freeModels) {
  if (!isFreeModel(model)) {
    throw new Error("Unsafe free model configuration");
  }
}


  const maxAttempts = Math.max(
    1,
    Math.min(3, Number(routing.maxAttempts) || 1)
  );

  function candidates(job) {
    const tier = job.budget || routing.defaultTier;

    // Paid execution remains disabled in v0.1.1.
    if (tier !== "free") {
      throw new Error("Paid execution is disabled");
    }

    const preferred = job.model || "auto";

    if (preferred !== "auto" && !freeModels.has(preferred)) {
      throw new Error("Model is not allowed");
    }

    const models = preferred === "auto"
      ? [...freeModels]
      : [preferred, ...freeModels];

    return [...new Set(models)].slice(0, maxAttempts);
  }

  function retryable(error) {
    return [
      "RATE_LIMIT",
      "PROVIDER_UNAVAILABLE",
      "AI_TIMEOUT"
    ].includes(error.code);
  }

  async function execute(job, runner) {
    const attempts = [];

    for (const model of candidates(job)) {
      const started = Date.now();

      try {
        const result = await runner({
          ...job,
          model
        });

        attempts.push({
          model,
          status: "success",
          durationMs: Date.now() - started
        });

        return {
          ...result,
          attempts
        };
      } catch (error) {
        attempts.push({
          model,
          status: "failed",
          code: error.code || "UNKNOWN",
          durationMs: Date.now() - started
        });

        if (!retryable(error)) break;
      }
    }

    return {
      error: "No model completed the task",
      attempts
    };
  }

  return {
    candidates,
    execute
  };
}
