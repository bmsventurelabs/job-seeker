// The settings screen, in the built extension against the real api and Postgres: choices kept across a reload, the
// search-now button they bring, and Delete my data, which removes the account and signs out. Runs after
// profiles.spec.ts (it deletes the account), and before sign-in.spec.ts, which signs in afresh.
// Then the free plan, and upgrading through PayFast's checkout, with PayFast's notification posted by the test.
// "Pages I visit" isn't driven here: turning it on needs Chrome's own permission prompt, which a test can't answer.
import { createHash } from 'node:crypto';
import path from 'node:path';
import { type BrowserContext, chromium, expect, type Page, test } from '@playwright/test';
import type { browser } from 'wxt/browser';
import { DEV_EXTENSION_ID } from '../playwright.config';

// Inside page.evaluate: the panel's own global.
declare const chrome: typeof browser;

const extension = path.resolve(import.meta.dirname, '../.output/e2e/chrome-mv3-dev');
const panel = `chrome-extension://${DEV_EXTENSION_ID}/sidepanel.html`;
let context: BrowserContext;
let page: Page;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  context = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    headless: true,
    viewport: { width: 400, height: 760 },
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
  });
  page = await context.newPage();
  await page.goto(panel);
  await page.getByRole('checkbox', { name: /I agree to the privacy policy/ }).check();
  await page.getByRole('button', { name: 'Sign in with Google' }).click();
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
});

test.afterAll(() => context?.close());

const API = 'http://localhost:3199';
// PHP's urlencode and PayFast's signature, as apps/api/src/billing/payfast.ts has them: the test plays PayFast.
const urlencode = (value: string) =>
  encodeURIComponent(value)
    .replace(/[!'()*~]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
    .replace(/%20/g, '+');
function payFastNotification(fields: [string, string][]): string {
  const body = fields.map(([key, value]) => `${key}=${urlencode(value)}`).join('&');
  const signature = createHash('md5')
    .update(`${body}&passphrase=${urlencode('jt7NOE43FZPn')}`)
    .digest('hex');
  return `${body}&signature=${signature}`;
}

const shot = (name: string) => page.screenshot({ path: test.info().outputPath(`${name}.png`), fullPage: true });
const settings = () => page.getByRole('button', { name: 'Settings', exact: true }).click();
const source = (name: string) => page.getByRole('switch', { name: `${name} source` });

test('shows the mockup’s choices, and keeps each change', async () => {
  await settings();
  await expect(source('JSearch')).toHaveAttribute('aria-checked', 'true');
  await expect(source('Adzuna')).toHaveAttribute('aria-checked', 'true');
  await expect(source('Company career boards')).toHaveAttribute('aria-checked', 'true');
  await expect(source('Pages I visit')).toHaveAttribute('aria-checked', 'false');
  await expect(page.getByLabel('Search automatically')).toHaveValue('morning');
  await expect(page.getByLabel('Notify me when a job scores over')).toHaveValue('75');
  await expect(page.getByLabel('Hide jobs older than')).toHaveValue('14');
  await expect(page.getByText('Signed in with Google · e2e@example.com')).toBeVisible();
  // The seeded account pays for Unlimited.
  await expect(page.getByText('Unlimited · R39 a month')).toBeVisible();
  await expect(page.getByText(/^Renews on /)).toBeVisible();
  await expect(page.locator('option[value="twice"]')).not.toHaveAttribute('disabled');
  await shot('settings');

  await source('Adzuna').click();
  await expect(source('Adzuna')).toHaveAttribute('aria-checked', 'false');
  await page.getByLabel('Search automatically').selectOption('manual');
  await page.getByLabel('Notify me when a job scores over').selectOption('never');
  await page.getByLabel('Hide jobs older than').selectOption('30');

  await page.reload();
  await settings();
  await expect(source('Adzuna')).toHaveAttribute('aria-checked', 'false');
  await expect(page.getByLabel('Search automatically')).toHaveValue('manual');
  await expect(page.getByLabel('Notify me when a job scores over')).toHaveValue('never');
  await expect(page.getByLabel('Hide jobs older than')).toHaveValue('30');
});

test('searches when asked, with "Only when I ask"', async () => {
  await page.getByRole('button', { name: 'Jobs', exact: true }).click();
  await page.getByRole('button', { name: 'Search now' }).click();
  await expect(page.getByText('Searching. New matches show here in a few minutes.')).toBeVisible();
});

test('fits the narrowest side panel', async () => {
  await page.setViewportSize({ width: 320, height: 760 });
  await settings();
  await expect(source('Pages I visit')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(false);
  await shot('settings-narrow');
  await page.setViewportSize({ width: 400, height: 760 });
});

test('deletes everything after asking, and signs out', async () => {
  await settings();
  await page.getByRole('button', { name: 'Delete my data' }).click();
  await expect(page.getByRole('alert')).toContainText('It can’t be undone.');
  await page.getByRole('button', { name: 'Keep my data' }).click();
  await expect(page.getByRole('alert')).toHaveCount(0);

  await page.getByRole('button', { name: 'Delete my data' }).click();
  await page.getByRole('button', { name: 'Delete everything' }).click();
  await expect(page.getByRole('button', { name: 'Sign in with Google' })).toBeVisible();
  expect(await page.evaluate(() => chrome.storage.local.get('session'))).toEqual({});

  // Signing in again starts a new, empty account.
  await page.getByRole('checkbox', { name: /I agree to the privacy policy/ }).check();
  await page.getByRole('button', { name: 'Sign in with Google' }).click();
  await expect(page.getByRole('heading', { name: 'Your profiles' })).toBeVisible();
  await expect(page.locator('.profile-card')).toHaveCount(0);
  await settings();
  await expect(page.getByLabel('Search automatically')).toHaveValue('morning');
  await page.getByRole('button', { name: 'Tracker', exact: true }).click();
  await expect(page.getByText('Nothing tracked yet')).toBeVisible();
});

test('warns when the free plan is used up, and Upgrade opens the plan in Settings', async () => {
  const limit = page.getByRole('alert').filter({ hasText: 'Free plan limit reached' });
  const newProfile = async (name: string) => {
    await page.getByLabel('Profile name', { exact: true }).fill(name);
    await page.getByRole('button', { name: 'Paste text' }).click();
    await page.getByLabel('Your CV as text', { exact: true }).fill('Thandi Mokoena\nPayroll administrator, Durban');
    await page.getByRole('button', { name: 'Parse with AI' }).click();
  };
  await page.getByRole('button', { name: 'Profiles', exact: true }).click();
  await newProfile('Payroll');
  await expect(page.getByText('from your pasted CV')).toBeVisible({ timeout: 10_000 });
  await page.getByRole('button', { name: 'Back to profiles' }).click();

  // A second profile is past the free plan's one.
  await newProfile('Bookkeeping');
  await expect(limit).toContainText('The free plan has 1 profile.');
  await shot('limit-profile');
  await limit.getByRole('button', { name: 'Upgrade to Unlimited' }).click();
  await expect(page.getByRole('heading', { name: 'Plan' })).toBeInViewport();
  await expect(page.locator('section[data-spotlight]')).toContainText('Free');
  await shot('limit-upgrade');

  // One search a day: the second is refused. Leaving Settings by the bar doesn't bring the plan back into focus.
  await page.getByRole('button', { name: 'Jobs', exact: true }).click();
  await page.getByRole('button', { name: 'Search now' }).click();
  await expect(page.getByText('Searching. New matches show here in a few minutes.')).toBeVisible();
  await page.getByRole('button', { name: 'Search now' }).click();
  await expect(limit).toContainText('The free plan searches once a day.');
  await shot('limit-search');
  await settings();
  await expect(page.locator('section[data-spotlight]')).toHaveCount(0);
});

test('starts a new account on the free plan, and upgrades it through PayFast', async () => {
  await settings();
  await expect(page.getByText('Free', { exact: true })).toBeVisible();
  await expect(page.getByText('Today: 0 of 5 autofills, 0 of 3 cover letters.')).toBeVisible();
  await expect(page.locator('option[value="twice"]')).toHaveAttribute('disabled', '');
  await shot('plan-free');

  const opened = context.waitForEvent('page');
  await page.getByRole('button', { name: 'Upgrade to Unlimited · R39 a month' }).click();
  const checkout = await opened;
  await checkout.waitForLoadState();
  expect(checkout.url()).toMatch(new RegExp(`^${API}/billing/checkout/[0-9a-f-]{36}$`));
  await expect(checkout.getByRole('button', { name: 'Continue to PayFast' })).toBeVisible();
  expect(await checkout.locator('form').getAttribute('action')).toBe('https://sandbox.payfast.co.za/eng/process');
  const paymentId = await checkout.locator('input[name="m_payment_id"]').inputValue();
  await checkout.screenshot({ path: test.info().outputPath('checkout.png') });
  await checkout.close();
  await expect(page.getByText('Finish paying on PayFast, in the new tab.')).toBeVisible();

  // PayFast's notification of the first payment.
  const res = await fetch(`${API}/billing/payfast/notify`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: payFastNotification([
      ['m_payment_id', paymentId],
      ['pf_payment_id', '1089250'],
      ['payment_status', 'COMPLETE'],
      ['item_name', 'Job Crawler Unlimited'],
      ['amount_gross', '39.00'],
      ['merchant_id', '10000100'],
      ['token', 'dc0521d3-55fe-269b-fa00-b647310d760f'],
    ]),
  });
  expect(res.status).toBe(200);

  await page.getByRole('button', { name: 'Check again' }).click();
  await expect(page.getByText('Unlimited · R39 a month')).toBeVisible();
  await expect(page.locator('option[value="twice"]')).not.toHaveAttribute('disabled');

  await page.getByRole('button', { name: 'Cancel subscription' }).click();
  await expect(page.getByRole('alert')).toContainText('No more payments are taken.');
  await page.getByRole('alert').getByRole('button', { name: 'Cancel subscription' }).click();
  await expect(page.getByText(/^Cancelled\. Unlimited until /)).toBeVisible();
});
