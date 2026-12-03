// The api's pre-deploy step (deploy/deploy.sh): applies pending migrations before the new version starts.
// The migrations are copied to ../drizzle next to dist/ by the Dockerfile.
import { runMigrations } from '@job-crawler/db';
import { z } from 'zod';

const url = z.url().parse(process.env.DATABASE_URL, { error: () => 'DATABASE_URL is not set' });
await runMigrations(url);
console.log('migrations applied');
