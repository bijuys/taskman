import type { DatabaseSync } from './db.js';

export type AiProvider = 'gemini' | 'openai' | 'claude';

export interface StoredAiConfig {
  provider: AiProvider | '';
  model: string;
  apiKey: string;
  source: 'database' | 'env' | 'none';
}

export interface PublicAiSettings {
  provider: AiProvider | '';
  model: string;
  hasApiKey: boolean;
  apiKeyHint: string | null;
  effectiveProvider: AiProvider | null;
  envFallbackProviders: AiProvider[];
}

const VALID_PROVIDERS = new Set<AiProvider>(['gemini', 'openai', 'claude']);

export const DEFAULT_AI_MODELS: Record<AiProvider, string> = {
  gemini: 'gemini-3.8-flash',
  openai: 'gpt-4o-mini',
  claude: 'claude-3-5-haiku-latest',
};

function getSetting(db: DatabaseSync, key: string): string {
  const row = db
    .prepare('SELECT value FROM app_settings WHERE key = ?')
    .get(key) as { value: string } | undefined;
  return row?.value ?? '';
}

function setSetting(db: DatabaseSync, key: string, value: string): void {
  const nowIso = new Date().toISOString();
  db.prepare(
    `INSERT OR REPLACE INTO app_settings (key, value, updated_at)
     VALUES (?, ?, ?)`,
  ).run(key, value, nowIso);
}

export function normalizeAiProvider(raw: unknown): AiProvider | '' {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim().toLowerCase();
  return VALID_PROVIDERS.has(trimmed as AiProvider) ? (trimmed as AiProvider) : '';
}

function getEnvFallbackKey(provider: AiProvider): string {
  if (provider === 'gemini') return process.env.GEMINI_API_KEY?.trim() ?? '';
  if (provider === 'openai') return process.env.OPENAI_API_KEY?.trim() ?? '';
  return process.env.ANTHROPIC_API_KEY?.trim() ?? '';
}

function getAvailableEnvProviders(): AiProvider[] {
  const list: AiProvider[] = [];
  if (process.env.GEMINI_API_KEY?.trim()) list.push('gemini');
  if (process.env.OPENAI_API_KEY?.trim()) list.push('openai');
  if (process.env.ANTHROPIC_API_KEY?.trim()) list.push('claude');
  return list;
}

function maskApiKey(key: string): string | null {
  if (!key) return null;
  if (key.length <= 6) return '••••••';
  return `••••${key.slice(-4)}`;
}

export function resolveAiConfig(db: DatabaseSync): StoredAiConfig {
  const dbProvider = normalizeAiProvider(getSetting(db, 'ai_provider'));
  const dbModel = getSetting(db, 'ai_model').trim();
  const dbKey = getSetting(db, 'ai_api_key').trim();

  if (dbProvider && dbKey) {
    return {
      provider: dbProvider,
      model: dbModel || DEFAULT_AI_MODELS[dbProvider],
      apiKey: dbKey,
      source: 'database',
    };
  }

  if (dbProvider) {
    const envKey = getEnvFallbackKey(dbProvider);
    if (envKey) {
      return {
        provider: dbProvider,
        model: dbModel || DEFAULT_AI_MODELS[dbProvider],
        apiKey: envKey,
        source: 'env',
      };
    }
  }

  const envProviders = getAvailableEnvProviders();
  if (envProviders.length > 0 && !dbProvider) {
    const first = envProviders[0];
    return {
      provider: first,
      model: DEFAULT_AI_MODELS[first],
      apiKey: getEnvFallbackKey(first),
      source: 'env',
    };
  }

  return {
    provider: dbProvider,
    model: dbModel,
    apiKey: '',
    source: 'none',
  };
}

export function isAiConfigured(db: DatabaseSync): boolean {
  const cfg = resolveAiConfig(db);
  return Boolean(cfg.provider && cfg.apiKey);
}

export function getPublicAiSettings(db: DatabaseSync): PublicAiSettings {
  const dbProvider = normalizeAiProvider(getSetting(db, 'ai_provider'));
  const dbModel = getSetting(db, 'ai_model').trim();
  const dbKey = getSetting(db, 'ai_api_key').trim();
  const resolved = resolveAiConfig(db);

  return {
    provider: dbProvider,
    model: dbModel,
    hasApiKey: Boolean(dbKey),
    apiKeyHint: maskApiKey(dbKey),
    effectiveProvider: resolved.provider && resolved.apiKey ? (resolved.provider as AiProvider) : null,
    envFallbackProviders: getAvailableEnvProviders(),
  };
}

export function updateAiSettings(
  db: DatabaseSync,
  payload: {
    provider?: unknown;
    model?: unknown;
    apiKey?: unknown;
    clearApiKey?: unknown;
  },
): PublicAiSettings {
  if (payload.provider !== undefined) {
    const nextProvider = normalizeAiProvider(payload.provider);
    setSetting(db, 'ai_provider', nextProvider);
  }
  if (typeof payload.model === 'string') {
    setSetting(db, 'ai_model', payload.model.trim().slice(0, 100));
  }
  if (payload.clearApiKey === true) {
    setSetting(db, 'ai_api_key', '');
  } else if (typeof payload.apiKey === 'string' && payload.apiKey.trim() !== '') {
    setSetting(db, 'ai_api_key', payload.apiKey.trim().slice(0, 500));
  }
  return getPublicAiSettings(db);
}

export class AiNotConfiguredError extends Error {
  constructor(
    message = 'AI explanation is not configured yet. Ask a Super Admin to add a Gemini, OpenAI, or Claude API key in the Admin Area.',
  ) {
    super(message);
    this.name = 'AiNotConfiguredError';
  }
}

export class AiProviderError extends Error {
  status: number;
  constructor(message: string, status = 502) {
    super(message);
    this.name = 'AiProviderError';
    this.status = status;
  }
}

function buildQuoteMeaningPrompt(text: string, author: string): string {
  const authorLine = author.trim() ? ` — ${author.trim()}` : '';
  return [
    'You are a practical productivity coach inside a daily task manager app.',
    `Explain the deeper meaning of the following quote and give one concrete, encouraging takeaway for completing today's tasks.`,
    'Keep the response concise (2 to 3 clear sentences, plain text without markdown bullet lists or headings).',
    '',
    `Quote: "${text.trim()}"${authorLine}`,
  ].join('\n');
}

async function callGemini(apiKey: string, model: string, prompt: string): Promise<string> {
  const res = await fetch('https://generativelanguage.googleapis.com/v1beta/interactions', {
    method: 'POST',
    headers: {
      'x-goog-api-key': apiKey,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model,
      input: prompt,
      store: false,
    }),
    signal: AbortSignal.timeout(20_000),
  });

  if (!res.ok) {
    let detail = `Gemini error (${res.status})`;
    try {
      const body = (await res.json()) as { error?: { message?: string } };
      if (body?.error?.message) detail = body.error.message;
    } catch {
      // Ignore non-JSON error body
    }
    throw new AiProviderError(detail, res.status === 401 || res.status === 403 ? 400 : 502);
  }

  const data = (await res.json()) as {
    output_text?: string | null;
    steps?: Array<{ type?: string; content?: Array<{ type?: string; text?: string }> }>;
    outputs?: Array<{ type?: string; text?: string }>;
  };

  let text = typeof data.output_text === 'string' ? data.output_text.trim() : '';
  if (!text && Array.isArray(data.steps)) {
    const modelOutputs = data.steps.filter((s) => s.type === 'model_output');
    const lastOutput = modelOutputs.at(-1);
    if (lastOutput && Array.isArray(lastOutput.content)) {
      text = lastOutput.content
        .filter((c) => c.type === 'text' && typeof c.text === 'string')
        .map((c) => c.text!.trim())
        .join(' ')
        .trim();
    }
  }
  if (!text && Array.isArray(data.outputs)) {
    text = data.outputs
      .filter((o) => o.type === 'text' && typeof o.text === 'string')
      .map((o) => o.text!.trim())
      .join(' ')
      .trim();
  }

  if (!text) {
    throw new AiProviderError('Gemini returned an empty response.', 502);
  }
  return text;
}

async function callOpenAi(apiKey: string, model: string, prompt: string): Promise<string> {
  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model,
      messages: [{ role: 'user', content: prompt }],
      max_tokens: 240,
      temperature: 0.6,
    }),
    signal: AbortSignal.timeout(20_000),
  });

  if (!res.ok) {
    let detail = `OpenAI error (${res.status})`;
    try {
      const body = (await res.json()) as { error?: { message?: string } };
      if (body?.error?.message) detail = body.error.message;
    } catch {
      // Ignore non-JSON error body
    }
    throw new AiProviderError(detail, res.status === 401 ? 400 : 502);
  }

  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string | null } }>;
  };
  const text = data.choices?.[0]?.message?.content?.trim();
  if (!text) {
    throw new AiProviderError('OpenAI returned an empty response.', 502);
  }
  return text;
}

async function callClaude(apiKey: string, model: string, prompt: string): Promise<string> {
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      model,
      max_tokens: 240,
      messages: [{ role: 'user', content: prompt }],
    }),
    signal: AbortSignal.timeout(20_000),
  });

  if (!res.ok) {
    let detail = `Claude error (${res.status})`;
    try {
      const body = (await res.json()) as { error?: { message?: string } };
      if (body?.error?.message) detail = body.error.message;
    } catch {
      // Ignore non-JSON error body
    }
    throw new AiProviderError(detail, res.status === 401 ? 400 : 502);
  }

  const data = (await res.json()) as {
    content?: Array<{ type?: string; text?: string }>;
  };
  const text = data.content
    ?.filter((part) => part.type === 'text' && typeof part.text === 'string')
    .map((part) => part.text!.trim())
    .join(' ')
    .trim();

  if (!text) {
    throw new AiProviderError('Claude returned an empty response.', 502);
  }
  return text;
}

export async function generateQuoteExplanation(
  db: DatabaseSync,
  quoteText: string,
  author: string,
): Promise<string> {
  const cfg = resolveAiConfig(db);
  if (!cfg.provider || !cfg.apiKey) {
    throw new AiNotConfiguredError();
  }

  const prompt = buildQuoteMeaningPrompt(quoteText, author);
  const model = cfg.model || DEFAULT_AI_MODELS[cfg.provider];

  if (cfg.provider === 'gemini') {
    return callGemini(cfg.apiKey, model, prompt);
  }
  if (cfg.provider === 'openai') {
    return callOpenAi(cfg.apiKey, model, prompt);
  }
  return callClaude(cfg.apiKey, model, prompt);
}
