export const providers = Object.freeze({
  openrouter: 'OpenRouter',
  opencode: 'OpenCode Zen / Go',
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  google: 'Google AI Studio',
  deepseek: 'DeepSeek',
  ollama: 'Ollama',
  groq: 'Groq',
  together: 'Together AI',
  fireworks: 'Fireworks AI',
  lmstudio: 'LM Studio',
  vercel: 'Vercel AI Gateway',
  aitunnel: 'AITUNNEL',
  polza: 'Polza.ai',
  proxyapi: 'ProxyAPI',
  vsegpt: 'VseGPT',
  jflow: 'JFlow / ZeroIQ'
});

export function providerInfo(id) {
  if (typeof id !== 'string' ||
      !/^[a-z0-9][a-z0-9_-]*$/.test(id))
    throw Error('INVALID_PROVIDER');

  return {
    id,
    name: Object.hasOwn(providers, id)
      ? providers[id] : id,
    type: ['ollama', 'lmstudio'].includes(id)
      ? 'local'
      : Object.hasOwn(providers, id)
        ? 'cloud' : 'custom'
  };
}
