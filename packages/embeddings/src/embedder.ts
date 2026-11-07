// Text → unit-length vectors through OpenRouter's embeddings API, with zero data retention required on
// every request (OpenRouter refuses the call when no endpoint for the model meets it). Batched, retried on
// rate limits and server errors.
import { DIMENSIONS, MODEL } from './model';

const URL = 'https://openrouter.ai/api/v1/embeddings';
/** Inputs per request: well under the provider's limit, small enough that one failure costs little. */
const BATCH = 64;
const ATTEMPTS = 5;
const TIMEOUT_MS = 30_000;

export interface Embedder {
  readonly model: string;
  readonly dimensions: number;
  /**
   * One vector per text. `query` marks questions (some models embed them differently; this one doesn't,
   * so it's kept for the call sites and a later model).
   */
  embed(
    texts: string[],
    options?: { query?: boolean; onProgress?: (done: number, total: number) => void },
  ): Promise<Float32Array[]>;
}

/** The provider refused or failed for good (bad key, no credit, no zero-retention endpoint). */
export class EmbeddingError extends Error {}

export interface EmbedderOptions {
  apiKey: string;
  model?: string;
  dimensions?: number;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

export function createEmbedder({
  apiKey,
  model = MODEL,
  dimensions = DIMENSIONS,
  fetchImpl = fetch,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
}: EmbedderOptions): Embedder {
  if (!apiKey) throw new EmbeddingError('No OpenRouter API key');

  async function batch(input: string[]): Promise<Float32Array[]> {
    for (let attempt = 1; ; attempt++) {
      let res: Response;
      try {
        res = await fetchImpl(URL, {
          method: 'POST',
          headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
          body: JSON.stringify({
            model,
            input,
            encoding_format: 'float',
            // Zero data retention, and no provider that trains on or keeps the text.
            provider: { zdr: true, data_collection: 'deny' },
          }),
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
      } catch (err) {
        if (attempt >= ATTEMPTS) throw new EmbeddingError(`OpenRouter unreachable: ${String(err)}`, { cause: err });
        await sleep(backoff(attempt));
        continue;
      }
      if (res.status === 429 || res.status >= 500) {
        const after = Number(res.headers.get('retry-after'));
        await res.body?.cancel();
        if (attempt >= ATTEMPTS) throw new EmbeddingError(`OpenRouter: HTTP ${res.status} after ${attempt} tries`);
        await sleep(Number.isFinite(after) && after > 0 ? Math.min(after, 30) * 1000 : backoff(attempt));
        continue;
      }
      const body = (await res.json().catch(() => null)) as {
        data?: { index?: number; embedding?: number[] }[];
        error?: { message?: string };
      } | null;
      if (!res.ok) throw new EmbeddingError(`OpenRouter: ${body?.error?.message ?? `HTTP ${res.status}`}`);
      const rows = [...(body?.data ?? [])].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
      if (rows.length !== input.length)
        throw new EmbeddingError(`OpenRouter returned ${rows.length} vectors for ${input.length} texts`);
      return rows.map((row) => {
        const v = row.embedding ?? [];
        if (v.length !== dimensions)
          throw new EmbeddingError(`${model} gave ${v.length} dimensions, expected ${dimensions}`);
        const len = Math.hypot(...v) || 1;
        return Float32Array.from(v, (x) => x / len);
      });
    }
  }

  return {
    model,
    dimensions,
    async embed(texts, { onProgress } = {}) {
      const out: Float32Array[] = [];
      for (let i = 0; i < texts.length; i += BATCH) {
        // An empty string is an API error; a passage is never empty, so a space keeps the count right.
        out.push(...(await batch(texts.slice(i, i + BATCH).map((t) => t || ' '))));
        onProgress?.(out.length, texts.length);
      }
      return out;
    },
  };
}

const backoff = (attempt: number) => Math.min(16_000, 500 * 2 ** attempt);
