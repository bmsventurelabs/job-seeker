import { defineConfig } from '@playwright/test';

export const E2E_PORT = 3199;
export const DEV_EXTENSION_ID = 'llfmpigahgaginpeonjlhpnnpjoddgam';

export default defineConfig({
  testDir: 'e2e',
  timeout: 60_000,
  workers: 1,
  webServer: {
    command: 'pnpm --filter @job-crawler/api exec tsx src/e2e-server.ts',
    url: `http://localhost:${E2E_PORT}/healthz`,
    env: { PORT: String(E2E_PORT), EXTENSION_IDS: DEV_EXTENSION_ID },
    reuseExistingServer: false,
    timeout: 60_000,
  },
});
