import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { createStorage } from './storage';

const endpoint = process.env.TEST_S3_ENDPOINT ?? 'http://localhost:59010';
const reachable = await fetch(`${endpoint}/minio/health/live`).then(
  (r) => r.ok,
  () => false,
);
if (!reachable && process.env.REQUIRE_SERVICES === '1')
  throw new Error(`The bucket is required but not at ${endpoint}`);

describe.skipIf(!reachable)('storage (MinIO)', () => {
  const storage = createStorage({
    S3_ENDPOINT: endpoint,
    S3_REGION: 'auto',
    S3_BUCKET: 'jobcrawler-test',
    S3_ACCESS_KEY_ID: 'jobcrawler',
    S3_SECRET_ACCESS_KEY: 'jobcrawler-dev-secret',
    S3_FORCE_PATH_STYLE: true,
  });

  beforeAll(() => storage.ensureBucket());

  it('moves a file through presigned URLs, then deletes a prefix', async () => {
    const prefix = `users/${randomUUID()}/`;
    const key = `${prefix}cv.txt`;
    const put = await storage.presignPut(key, { contentType: 'text/plain', expiresIn: 60 });
    const up = await fetch(put, { method: 'PUT', body: 'a cv', headers: { 'content-type': 'text/plain' } });
    expect(up.status).toBe(200);

    const down = await fetch(await storage.presignGet(key, { expiresIn: 60 }));
    expect(await down.text()).toBe('a cv');
    expect(await storage.head(key)).toMatchObject({ size: 4, contentType: 'text/plain' });

    expect(await storage.deletePrefix(prefix)).toBe(1);
    expect(await storage.get(key)).toBeNull();
  });
});

// MinIO doesn't implement bucket CORS, so this checks the request Garage gets.
describe('allowBrowserAccess', () => {
  it('sets one rule: PUT and GET, with a content type, from the given origins only', async () => {
    const { createServer } = await import('node:http');
    const seen: { method?: string; url?: string; body: string } = { body: '' };
    const server = createServer((req, res) => {
      seen.method = req.method;
      seen.url = req.url;
      req.on('data', (chunk: Buffer) => (seen.body += chunk.toString()));
      req.on('end', () => res.writeHead(200).end());
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as { port: number };
    try {
      const storage = createStorage({
        S3_ENDPOINT: `http://127.0.0.1:${port}`,
        S3_REGION: 'garage',
        S3_BUCKET: 'jobcrawler-files',
        S3_ACCESS_KEY_ID: 'key',
        S3_SECRET_ACCESS_KEY: 'secret',
        S3_FORCE_PATH_STYLE: true,
      });
      await storage.allowBrowserAccess(['chrome-extension://abc']);
    } finally {
      server.close();
    }
    expect(seen.method).toBe('PUT');
    expect(seen.url).toBe('/jobcrawler-files/?cors=');
    const rules = seen.body.match(/<CORSRule>/g) ?? [];
    expect(rules).toHaveLength(1);
    expect(seen.body).toContain('<AllowedOrigin>chrome-extension://abc</AllowedOrigin>');
    expect(seen.body).toContain('<AllowedMethod>PUT</AllowedMethod>');
    expect(seen.body).toContain('<AllowedMethod>GET</AllowedMethod>');
    expect(seen.body).not.toContain('<AllowedMethod>DELETE</AllowedMethod>');
    expect(seen.body).toContain('<AllowedHeader>content-type</AllowedHeader>');
  });
});
