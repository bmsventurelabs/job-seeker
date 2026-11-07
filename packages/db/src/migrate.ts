import { fileURLToPath } from 'node:url';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';

/**
 * The drizzle/ folder next to this package's src/. When bundled into an app's dist/, it resolves to
 * <app>/drizzle, which is where the Dockerfile copies the migrations.
 */
export const migrationsFolder = fileURLToPath(new URL('../drizzle', import.meta.url));

/** Applies every migration not yet applied (tracked in drizzle.__drizzle_migrations). Safe to run on every deploy. */
export async function runMigrations(url: string, folder = migrationsFolder): Promise<void> {
  const pool = new pg.Pool({ connectionString: url, max: 1 });
  try {
    await migrate(drizzle(pool), { migrationsFolder: folder });
  } finally {
    await pool.end();
  }
}
