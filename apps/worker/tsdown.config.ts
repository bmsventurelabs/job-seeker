import { defineConfig } from 'tsdown';

// One ESM file for the Docker image. Workspace packages export TypeScript source, so they are bundled in;
// npm dependencies stay external and come from node_modules.
export default defineConfig({
  entry: ['src/index.ts'],
  platform: 'node',
  target: 'node24',
  format: 'esm',
  deps: { alwaysBundle: [/^@job-crawler\//] },
  sourcemap: true,
});
