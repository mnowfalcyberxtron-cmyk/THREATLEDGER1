export interface GroqMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface GroqCompletionResult {
  content: string;
  model: string;
  keyUsed: 'PRIMARY' | 'FALLBACK' | 'FALLBACK_2';
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
  };
}

const GROQ_ENDPOINT = 'https://api.groq.com/openai/v1/chat/completions';
const DEFAULT_MODEL = process.env.GROQ_MODEL || 'openai/gpt-oss-120b';
const FALLBACK_MODELS = ['openai/gpt-oss-120b', 'openai/gpt-oss-20b', 'qwen/qwen3.8-27b'];

async function invokeGroq(
  apiKey: string,
  messages: GroqMessage[],
  model: string,
  temperature: number,
  maxTokens: number
): Promise<{ ok: boolean; status: number; data?: any; errorText?: string }> {
  const res = await fetch(GROQ_ENDPOINT, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${apiKey.trim()}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model,
      messages,
      temperature,
      max_tokens: maxTokens,
    }),
    signal: AbortSignal.timeout(45000),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => res.statusText);
    return { ok: false, status: res.status, errorText: errText };
  }

  const data = await res.json();
  return { ok: true, status: res.status, data };
}

/**
 * Calls Groq Chat Completions using GROQ_API_KEY and automatically fails over
 * to GROQ_API_KEY_FALLBACK if the primary key fails or is rate-limited.
 */
export async function callGroqWithFailover(
  messages: GroqMessage[],
  options?: {
    model?: string;
    temperature?: number;
    maxTokens?: number;
  }
): Promise<GroqCompletionResult> {
  const primaryKey = process.env.GROQ_API_KEY?.trim();
  const fallbackKey = process.env.GROQ_API_KEY_FALLBACK?.trim();
  const fallbackKey2 = process.env.GROQ_API_KEY_FALLBACK_2?.trim();

  if (!primaryKey && !fallbackKey && !fallbackKey2) {
    throw new Error('GROQ_API_KEY is not configured in environment variables.');
  }

  const primaryModel = options?.model || DEFAULT_MODEL;
  const candidateModels = Array.from(new Set([primaryModel, ...FALLBACK_MODELS]));
  const temperature = options?.temperature ?? 0.2;
  const maxTokens = options?.maxTokens ?? 4096;

  const keys: Array<{ label: 'PRIMARY' | 'FALLBACK' | 'FALLBACK_2'; value: string }> = [];
  if (primaryKey) keys.push({ label: 'PRIMARY', value: primaryKey });
  if (fallbackKey) keys.push({ label: 'FALLBACK', value: fallbackKey });
  if (fallbackKey2) keys.push({ label: 'FALLBACK_2', value: fallbackKey2 });

  let lastError = 'Unknown Groq API error';

  for (const model of candidateModels) {
    for (const key of keys) {
      try {
        const res = await invokeGroq(key.value, messages, model, temperature, maxTokens);
        const content = res.data?.choices?.[0]?.message?.content?.trim();
        if (res.ok && content) {
          return {
            content,
            model: res.data.model || model,
            keyUsed: key.label,
            usage: res.data.usage,
          };
        }
        lastError = `${key.label} (${model}) HTTP ${res.status}: ${res.errorText || 'Empty response'}`;
        console.warn(`[Groq] ${lastError}`);
      } catch (err: any) {
        lastError = `${key.label} (${model}) error: ${err?.message || err}`;
        console.warn(`[Groq] ${lastError}`);
      }
    }
  }

  throw new Error(`All Groq keys and models failed. Last error: ${lastError}`);
}
