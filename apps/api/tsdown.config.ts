import { defineConfig } from 'tsdown';

// ESM files for the Docker image: the server and the pre-deploy migration. Workspace packages export
// TypeScript source, so they are bundled in; npm dependencies stay external and come from node_modules.
export default defineConfig({
  entry: ['src/index.ts', 'src/migrate.ts'],
  platform: 'node',
  target: 'node24',
  format: 'esm',
  deps: { alwaysBundle: [/^@job-crawler\//] },
  sourcemap: true,
});
