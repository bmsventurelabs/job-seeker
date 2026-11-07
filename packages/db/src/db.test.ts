import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase, type Database, ping } from './client';
import { createTestDatabase, postgresAvailable, type TestDatabase } from './testing';

const available = await postgresAvailable();

describe.skipIf(!available)('database (Postgres)', () => {
  let testDb: TestDatabase;
  let database: Database;

  beforeAll(async () => {
    testDb = await createTestDatabase();
    database = createDatabase(testDb.url, { max: 2 });
  });
  afterAll(async () => {
    await database?.close();
    await testDb?.drop();
  });

  it('answers a ping', async () => {
    expect(await ping(database.db)).toBe(true);
  });

  it('has pgvector enabled and able to rank vectors', async () => {
    const { rows } = await database.pool.query(`select '[1,0]'::vector <=> '[0,1]'::vector as distance`);
    expect(Number(rows[0].distance)).toBe(1);
  });
});
