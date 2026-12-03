import { defineConfig } from 'drizzle-kit';

// `pnpm --filter @job-crawler/db generate` writes a new SQL migration into drizzle/ from the schema diff.
// Migrations are committed and applied by src/migrate-cli.ts (deploy/deploy.sh runs it before each api deploy).
export default defineConfig({
  dialect: 'postgresql',
  schema: './src/schema.ts',
  out: './drizzle',
  dbCredentials: { url: process.env.DATABASE_URL ?? 'postgres://jobcrawler:jobcrawler@localhost:54330/jobcrawler' },
});
