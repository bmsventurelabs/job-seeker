// Phase 0's "done when": sign in from the built extension and call an authenticated Mastra endpoint. The extension
// runs in Chromium against the real api, Postgres and Mastra; only Google's page is stood in (apps/api/src/e2e-server.ts).
import path from 'node:path';
import { type BrowserContext, chromium, expect, test } from '@playwright/test';
import type { browser } from 'wxt/browser';
import { DEV_EXTENSION_ID } from '../playwright.config';

// Inside page.evaluate: the panel's own global.
declare const chrome: typeof browser;

const extension = path.resolve(import.meta.dirname, '../.output/e2e/chrome-mv3-dev');
let context: BrowserContext;

test.beforeAll(async () => {
  context = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    headless: true,
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
  });
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
  expect(new URL(worker.url()).host).toBe(DEV_EXTENSION_ID);
});

test.afterAll(() => context?.close());

const panel = `chrome-extension://${DEV_EXTENSION_ID}/sidepanel.html`;

test('asks for only the permissions it needs', async () => {
  const page = await context.newPage();
  await page.goto(panel);
  const manifest = await page.evaluate(() => chrome.runtime.getManifest());
  expect([...manifest.permissions!].sort()).toEqual([
    'activeTab',
    'alarms',
    'identity',
    'notifications',
    'scripting',
    'sidePanel',
    'storage',
  ]);
  expect(manifest.host_permissions).toEqual(['http://localhost:3199/*']);
  await page.close();
});

test('signs in, calls the authenticated Mastra endpoint, stays signed in, signs out', async () => {
  const page = await context.newPage();
  await page.goto(panel);

  // POPIA: nothing is sent until the person agrees to the privacy policy and the terms.
  const signIn = page.getByRole('button', { name: 'Sign in with Google' });
  await expect(signIn).toBeDisabled();
  await expect(page.getByRole('link', { name: 'privacy policy' })).toHaveAttribute(
    'href',
    'http://localhost:4173/privacy',
  );
  await expect(page.getByRole('link', { name: 'terms of service' })).toHaveAttribute(
    'href',
    'http://localhost:4173/terms',
  );
  await page.getByRole('checkbox', { name: /terms of service/ }).check();
  await page.screenshot({ path: test.info().outputPath('sign-in.png') });
  await signIn.click();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await expect(page.getByText('Signed in with Google · e2e@example.com')).toBeVisible();

  const reply = await page.evaluate(() => chrome.runtime.sendMessage({ type: 'mastra.ping' }));
  expect(reply).toMatchObject({ ok: true, data: { userId: expect.stringMatching(/^[0-9a-f-]{36}$/) } });

  // The panel holds no tokens: the session is the service worker's, in the extension's storage.
  await page.reload();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await expect(page.getByText('Signed in with Google · e2e@example.com')).toBeVisible();
  const stored = await page.evaluate(() => chrome.storage.local.get('session'));
  expect(stored.session).toMatchObject({ accessToken: expect.any(String), refreshToken: expect.any(String) });

  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('button', { name: 'Sign in with Google' })).toBeVisible();
  expect(await page.evaluate(() => chrome.storage.local.get('session'))).toEqual({});
});
