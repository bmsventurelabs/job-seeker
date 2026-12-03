// For integration tests in any package: a throwaway database per test file, migrated, dropped at the end.
// Tests that need Postgres skip when it isn't running (start it with `pnpm services:up`), unless
// REQUIRE_SERVICES=1 (CI), where a missing database fails the run instead of hiding it.
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { runMigrations } from './migrate';

export const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? 'postgres://jobcrawler:jobcrawler@localhost:54330/jobcrawler';

/** True when the test Postgres answers; throws instead when REQUIRE_SERVICES=1. */
export async function postgresAvailable(url = TEST_DATABASE_URL): Promise<boolean> {
  const client = new pg.Client({ connectionString: url, connectionTimeoutMillis: 2_000 });
  try {
    await client.connect();
    return true;
  } catch (err) {
    if (process.env.REQUIRE_SERVICES === '1')
      throw new Error(`Postgres is required but not reachable at ${url}`, { cause: err });
    return false;
  } finally {
    await client.end().catch(() => {});
  }
}

export interface TestDatabase {
  url: string;
  drop(): Promise<void>;
}

/** Creates `jobcrawler_test_<random>` next to the database in `adminUrl` and applies the migrations. */
export async function createTestDatabase(adminUrl = TEST_DATABASE_URL): Promise<TestDatabase> {
  const name = `jobcrawler_test_${randomBytes(6).toString('hex')}`;
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  try {
    await admin.query(`CREATE DATABASE ${name}`);
  } finally {
    await admin.end();
  }
  const url = new URL(adminUrl);
  url.pathname = `/${name}`;
  await runMigrations(url.toString());
  return {
    url: url.toString(),
    async drop() {
      const c = new pg.Client({ connectionString: adminUrl });
      await c.connect();
      try {
        await c.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      } finally {
        await c.end();
      }
    },
  };
}
