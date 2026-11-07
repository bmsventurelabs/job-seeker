import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Creating and migrating a throwaway database can take a while when the whole repo tests in parallel.
  test: { hookTimeout: 30_000, testTimeout: 30_000 },
});
