const OLLAMA_HOST = process.env.OLLAMA_HOST || 'http://ollama:11434';
const LLM_MODEL = process.env.LLM_MODEL || 'phi4-mini';
const EMBED_MODEL = process.env.EMBED_MODEL || 'nomic-embed-text';

export interface OllamaChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface OllamaGenerateResponse {
  response: string;
  done: boolean;
}

/**
 * Call Ollama chat completion with optional JSON format.
 */
export async function ollamaChat(
  messages: OllamaChatMessage[],
  options?: { json?: boolean; temperature?: number }
): Promise<string> {
  const body: Record<string, unknown> = {
    model: LLM_MODEL,
    messages,
    stream: false,
    options: {
      temperature: options?.temperature ?? 0.3,
      num_predict: 1024,
    },
  };

  if (options?.json) {
    body.format = 'json';
  }

  const res = await fetch(`${OLLAMA_HOST}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Ollama chat error ${res.status}: ${text}`);
  }

  const data = await res.json();
  return data.message?.content || '';
}

/**
 * Generate embeddings via Ollama.
 */
export async function ollamaEmbed(text: string): Promise<number[]> {
  const res = await fetch(`${OLLAMA_HOST}/api/embeddings`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: EMBED_MODEL,
      prompt: text,
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Ollama embeddings error ${res.status}: ${errText}`);
  }

  const data = await res.json();
  return data.embedding;
}

/**
 * Cosine similarity between two vectors.
 */
export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}
