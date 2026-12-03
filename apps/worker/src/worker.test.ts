import { startQueue } from '@job-crawler/db';
import { createTestDatabase, postgresAvailable, type TestDatabase } from '@job-crawler/db/testing';
import pg from 'pg';
import { pino } from 'pino';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { startWorker, type Worker } from './worker';

const available = await postgresAvailable();

describe.skipIf(!available)('worker (Postgres)', () => {
  let testDb: TestDatabase;
  let worker: Worker;

  beforeAll(async () => {
    testDb = await createTestDatabase();
    worker = await startWorker({ databaseUrl: testDb.url, logger: pino({ level: 'silent' }) });
  });

  afterAll(async () => {
    await worker?.stop(5_000);
    await testDb?.drop();
  });

  it('runs a Mastra workflow from a pg-boss job and stores the run in Postgres', async () => {
    const sender = await startQueue(testDb.url, { role: 'sender', onError: () => {} });
    const client = new pg.Client({ connectionString: testDb.url });
    await client.connect();
    try {
      await sender.send('mastra.ping', {});
      await vi.waitFor(
        async () => {
          const { rows } = await client.query(
            `select 1 from mastra.mastra_workflow_snapshot where workflow_name = 'ping'`,
          );
          expect(rows.length).toBeGreaterThan(0);
        },
        { timeout: 15_000, interval: 250 },
      );
    } finally {
      await client.end();
      await sender.stop(1_000);
    }
  }, 20_000);

  it('schedules auth.cleanup daily', async () => {
    const sender = await startQueue(testDb.url, { role: 'sender', onError: () => {} });
    try {
      const schedules = await sender.boss.getSchedules();
      expect(schedules).toContainEqual(expect.objectContaining({ name: 'auth.cleanup', cron: '17 3 * * *' }));
    } finally {
      await sender.stop(1_000);
    }
  });

  it('refuses a payload that does not match the job schema', async () => {
    const sender = await startQueue(testDb.url, { role: 'sender', onError: () => {} });
    try {
      await expect(
        // @ts-expect-error: wrong payload on purpose
        sender.send('auth.cleanup', 'nope'),
      ).rejects.toThrow();
    } finally {
      await sender.stop(1_000);
    }
  });
});
