export interface GroqMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface GroqCompletionResult {
  content: string;
  model: string;
  keyUsed: 'PRIMARY' | 'FALLBACK';
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
  };
}

const GROQ_ENDPOINT = 'https://api.groq.com/openai/v1/chat/completions';
const DEFAULT_MODEL = process.env.GROQ_MODEL || 'llama-3.3-70b-versatile';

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

  if (!primaryKey && !fallbackKey) {
    throw new Error('GROQ_API_KEY is not configured in environment variables.');
  }

  const model = options?.model || DEFAULT_MODEL;
  const temperature = options?.temperature ?? 0.2;
  const maxTokens = options?.maxTokens ?? 2048;

  if (primaryKey) {
    try {
      const primaryRes = await invokeGroq(primaryKey, messages, model, temperature, maxTokens);
      if (primaryRes.ok && primaryRes.data?.choices?.[0]?.message?.content) {
        return {
          content: primaryRes.data.choices[0].message.content,
          model: primaryRes.data.model || model,
          keyUsed: 'PRIMARY',
          usage: primaryRes.data.usage,
        };
      }
      console.warn(`[Groq] Primary key failed (HTTP ${primaryRes.status}), attempting fallback key...`);
    } catch (err: any) {
      console.warn('[Groq] Primary key network/timeout error, attempting fallback key:', err?.message || err);
    }
  }

  if (fallbackKey) {
    const fallbackRes = await invokeGroq(fallbackKey, messages, model, temperature, maxTokens);
    if (fallbackRes.ok && fallbackRes.data?.choices?.[0]?.message?.content) {
      return {
        content: fallbackRes.data.choices[0].message.content,
        model: fallbackRes.data.model || model,
        keyUsed: 'FALLBACK',
        usage: fallbackRes.data.usage,
      };
    }
    throw new Error(`Groq fallback key failed (HTTP ${fallbackRes.status}): ${fallbackRes.errorText || 'Unknown error'}`);
  }

  throw new Error('Primary Groq API key failed and no fallback key is configured.');
}
