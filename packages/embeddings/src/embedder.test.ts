import { describe, expect, it } from 'vitest';
import { createEmbedder, EmbeddingError } from './embedder';
import { DIMENSIONS, MODEL } from './model';

/** OpenRouter as the embedder sees it: answers in order, or the statuses given first. */
function fakeOpenRouter({ statuses = [] as number[], dims = DIMENSIONS, shuffle = false } = {}) {
  const requests: { auth: string | null; body: Record<string, unknown> }[] = [];
  const fetchImpl = (async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as { input: string[] };
    requests.push({ auth: new Headers(init.headers).get('authorization'), body });
    const status = statuses.shift();
    if (status) return new Response(JSON.stringify({ error: { message: `status ${status}` } }), { status });
    const data = body.input.map((text, index) => ({
      index,
      embedding: Array.from({ length: dims }, (_, i) => (i === text.length % dims ? 3 : 0)),
    }));
    if (shuffle) data.reverse();
    return new Response(JSON.stringify({ data }), { status: 200 });
  }) as unknown as typeof fetch;
  return { fetchImpl, requests };
}

const noWait = async () => undefined;

describe('OpenRouter embedder', () => {
  it('asks for the model with zero data retention required, and returns unit vectors in input order', async () => {
    const or = fakeOpenRouter({ shuffle: true });
    const embedder = createEmbedder({ apiKey: 'k', fetchImpl: or.fetchImpl, sleep: noWait });
    const [a, b] = await embedder.embed(['ab', 'abcd']);
    expect(or.requests[0]!.auth).toBe('Bearer k');
    expect(or.requests[0]!.body).toMatchObject({
      model: MODEL,
      input: ['ab', 'abcd'],
      provider: { zdr: true, data_collection: 'deny' },
    });
    expect(a!.length).toBe(DIMENSIONS);
    expect(a![2]).toBeCloseTo(1); // normalised, and the reversed answer put back in order
    expect(b![4]).toBeCloseTo(1);
  });

  it('batches 64 texts per request and reports progress', async () => {
    const or = fakeOpenRouter();
    const seen: string[] = [];
    const texts = Array.from({ length: 130 }, (_, i) => `passage ${i}`);
    const out = await createEmbedder({ apiKey: 'k', fetchImpl: or.fetchImpl, sleep: noWait }).embed(texts, {
      onProgress: (d, t) => seen.push(`${d}/${t}`),
    });
    expect(out).toHaveLength(130);
    expect(or.requests.map((r) => (r.body['input'] as string[]).length)).toEqual([64, 64, 2]);
    expect(seen).toEqual(['64/130', '128/130', '130/130']);
  });

  it('retries rate limits and server errors, then gives up', async () => {
    const or = fakeOpenRouter({ statuses: [429, 502] });
    const out = await createEmbedder({ apiKey: 'k', fetchImpl: or.fetchImpl, sleep: noWait }).embed(['x']);
    expect(out).toHaveLength(1);
    expect(or.requests).toHaveLength(3);

    const down = fakeOpenRouter({ statuses: [503, 503, 503, 503, 503] });
    await expect(
      createEmbedder({ apiKey: 'k', fetchImpl: down.fetchImpl, sleep: noWait }).embed(['x']),
    ).rejects.toThrow(/HTTP 503 after 5 tries/);
  });

  it('a refusal (no zero-retention endpoint, bad key) fails at once with its message', async () => {
    const or = fakeOpenRouter({ statuses: [404] });
    const err = await createEmbedder({ apiKey: 'k', fetchImpl: or.fetchImpl, sleep: noWait })
      .embed(['x'])
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(EmbeddingError);
    expect((err as Error).message).toMatch(/status 404/);
    expect(or.requests).toHaveLength(1);
  });

  it('wrong dimensions or a missing key are errors', async () => {
    const short = fakeOpenRouter({ dims: 384 });
    await expect(
      createEmbedder({ apiKey: 'k', fetchImpl: short.fetchImpl, sleep: noWait }).embed(['x']),
    ).rejects.toThrow(/384 dimensions, expected 3072/);
    expect(() => createEmbedder({ apiKey: '' })).toThrow(/No OpenRouter API key/);
  });
});

// The real thing, when a key is around (OPENROUTER_API_KEY): costs a fraction of a cent.
const key = process.env['OPENROUTER_API_KEY'];
describe.skipIf(!key)('OpenRouter embedder, live', () => {
  it('a question lands nearer the passage that answers it', async () => {
    const embedder = createEmbedder({ apiKey: key! });
    const [q] = await embedder.embed(['Why do you want to work here?'], { query: true });
    const [motivation, weather] = await embedder.embed([
      'I want to join because your product helps people prepare for interviews, which I care about.',
      'The weather in Cape Town was sunny with a light breeze all week.',
    ]);
    const dot = (a: Float32Array, b: Float32Array) => a.reduce((s, v, i) => s + v * b[i]!, 0);
    expect(q!.length).toBe(3072);
    expect(dot(q!, motivation!)).toBeGreaterThan(dot(q!, weather!) + 0.1);
  }, 60_000);
});
