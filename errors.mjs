
export function classifyError(details) {
  const text = String(details || "");

  let code = "UNKNOWN";
  let message = "Model execution failed";

  if (/\b429\b|rate.limit|too many requests/i.test(text)) {
    code = "RATE_LIMIT";
    message = "Provider rate limit";
  } else if (/\b(401|403)\b|unauthorized|forbidden|invalid.api.key/i.test(text)) {
    code = "AUTH_ERROR";
    message = "Provider authorization failed";
  } else if (/\b402\b|insufficient.credits|payment.required/i.test(text)) {
    code = "BUDGET_ERROR";
    message = "Provider payment required";
  } else if (/\b(502|503|504)\b|service.unavailable|overloaded/i.test(text)) {
    code = "PROVIDER_UNAVAILABLE";
    message = "Provider unavailable";
  } else if (/timeout|timed.out|deadline.exceeded/i.test(text)) {
    code = "AI_TIMEOUT";
    message = "AI timeout";
  }

  return Object.assign(new Error(message), { code });
}
