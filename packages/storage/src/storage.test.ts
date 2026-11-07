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
    S3_BUCKET: 'jobseeker-test',
    S3_ACCESS_KEY_ID: 'jobseeker',
    S3_SECRET_ACCESS_KEY: 'jobseeker-dev-secret',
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
