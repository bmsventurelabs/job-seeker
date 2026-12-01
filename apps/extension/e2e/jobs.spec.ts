// The jobs list and detail screens, in the built extension against the real api and Postgres, with the ranked list
// the worker would have left (apps/api/src/e2e-seed.ts).
import path from 'node:path';
import { type BrowserContext, chromium, expect, type Page, test } from '@playwright/test';
import type { browser } from 'wxt/browser';
import { DEV_EXTENSION_ID, E2E_PORT } from '../playwright.config';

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

const cards = () => page.getByRole('listitem');
const shot = (name: string) => page.screenshot({ path: test.info().outputPath(`${name}.png`) });

test('lists the active profile’s jobs, best fit first, and pages through them', async () => {
  await expect(page.getByText('Accountant', { exact: true })).toBeVisible();
  await expect(cards()).toHaveCount(50);
  await expect(cards().first()).toContainText('Financial Accountant');
  await expect(cards().first()).toContainText('86');
  await expect(cards().first()).toContainText('Eight years of month-end close');
  await expect(cards().first()).toContainText('Greenhouse');
  await expect(cards().first()).toContainText('2 days ago');
  await expect(page.getByRole('button', { name: 'All 55' })).toHaveAttribute('aria-pressed', 'true');
  await shot('list');

  await page.getByRole('button', { name: 'Show more' }).click();
  await expect(cards()).toHaveCount(55);
  await expect(page.getByRole('button', { name: 'Show more' })).toHaveCount(0);
});

test('credits Adzuna on its jobs', async () => {
  await expect(page.getByRole('listitem').filter({ hasText: 'Bookkeeper' })).toContainText('Jobs by Adzuna');
});

test('filters to high-fit jobs, and says when a filter has none', async () => {
  await page.getByRole('button', { name: 'High fit 2' }).click();
  await expect(cards()).toHaveCount(2);
  await page.getByRole('button', { name: 'Saved 0' }).click();
  await expect(page.getByText('No saved jobs yet')).toBeVisible();
  await page.getByRole('button', { name: 'All 55' }).click();
  await expect(cards()).toHaveCount(50);
});

test('opens a job with its score, reasons, missing keywords and links, and comes back to the same place', async () => {
  const scrollTop = () => page.getByRole('main').evaluate((el) => el.scrollTop);
  await page.getByRole('main').evaluate((el) => (el.scrollTop = 300));
  // Playwright scrolls what it's about to click into view, so the place to come back to is where that leaves it.
  await cards().nth(2).hover();
  const place = await scrollTop();
  expect(place).toBeGreaterThan(0);
  await cards().nth(2).getByRole('button').first().click();

  await expect(page.getByRole('heading', { name: /^Management Accountant/ })).toBeVisible();
  // The list is still there underneath, hidden, which getByText alone would find too.
  const detail = page.locator('main.detail');
  await expect(detail.getByText('Medium fit')).toBeVisible();
  await expect(detail.getByText('Asks for consolidations')).toBeVisible();
  await expect(detail.getByText('Power BI')).toBeVisible();
  await expect(detail.getByText('Prepare the group’s monthly management accounts.')).toBeVisible();
  // What it opens is autofill.spec.ts's.
  await expect(page.getByRole('button', { name: 'Open job page & autofill' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Read full description' })).toHaveAttribute(
    'href',
    /^https:\/\/jobs\.example\.com\/2$/,
  );
  await shot('detail');

  await page.getByRole('button', { name: 'Back to jobs' }).click();
  await expect(page.getByRole('main')).toBeVisible();
  expect(await scrollTop()).toBe(place);
});

test('fits a long title in the narrowest side panel', async () => {
  await page.setViewportSize({ width: 320, height: 760 });
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  expect(overflow).toBe(false);
  await shot('narrow');
  await page.setViewportSize({ width: 400, height: 760 });
});

test('saves a job, keeping it saved after a reload, and takes it back', async () => {
  await cards().first().getByRole('button').first().click();
  const save = page.getByRole('button', { name: 'Save job' });
  await expect(save).toHaveAttribute('aria-pressed', 'false');
  await save.click();
  await expect(save).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Back to jobs' }).click();
  await expect(page.getByRole('button', { name: 'Saved 1' })).toBeVisible();

  await page.reload();
  await page.getByRole('button', { name: 'Saved 1' }).click();
  await expect(cards()).toHaveCount(1);
  await cards().first().getByRole('button').first().click();
  await expect(save).toHaveAttribute('aria-pressed', 'true');
  await save.click();
  await expect(save).toHaveAttribute('aria-pressed', 'false');
  await page.getByRole('button', { name: 'Back to jobs' }).click();
  await expect(page.getByRole('button', { name: 'Saved 0' })).toBeVisible();
  await expect(page.getByText('No saved jobs yet')).toBeVisible();
  await page.getByRole('button', { name: 'All 55' }).click();
});

test('not for me takes a job off the list once back, and can be undone while it is open', async () => {
  await cards().nth(1).getByRole('button').first().click();
  const notForMe = page.getByRole('button', { name: 'Not for me' });
  await notForMe.click();
  await expect(notForMe).toHaveAttribute('aria-pressed', 'true');
  await notForMe.click();
  await expect(notForMe).toHaveAttribute('aria-pressed', 'false');
  await notForMe.click();
  await expect(notForMe).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Back to jobs' }).click();
  await expect(page.getByRole('button', { name: 'All 54' })).toBeVisible();
  await expect(page.getByText('Senior Finance Business Partner')).toHaveCount(0);
});

test('removes a job from the list, and Undo puts it back', async () => {
  await expect(cards().first()).toContainText('Financial Accountant');
  await cards().first().getByRole('button', { name: 'Remove Financial Accountant from my jobs' }).click();
  await expect(page.getByText('Removed “Financial Accountant”')).toBeVisible();
  await expect(page.getByRole('button', { name: 'All 53' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'High fit 0' })).toBeVisible();
  await expect(page.getByText('Financial Accountant', { exact: true })).toHaveCount(0);
  await shot('removed');

  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByRole('button', { name: 'All 54' })).toBeVisible();
  await expect(cards().first()).toContainText('Financial Accountant');

  // Gone for good once it's removed and left: it stays off the list after a reload.
  await cards().first().getByRole('button', { name: 'Remove Financial Accountant from my jobs' }).click();
  await expect(page.getByRole('button', { name: 'All 53' })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('button', { name: 'All 53' })).toBeVisible();
  await expect(page.getByText('Financial Accountant', { exact: true })).toHaveCount(0);
});

test('searches now, whatever the schedule in Settings', async () => {
  await page.getByRole('button', { name: 'Search now' }).hover();
  await page.waitForTimeout(600);
  await shot('search-tip');
  await page.getByRole('button', { name: 'Search now' }).click();
  await expect(page.getByText('Searching. New matches show here in a few minutes.')).toBeVisible();
  await shot('search-now');
});

test('opens on profiles when there is none, says so on jobs, and can still sign out', async () => {
  await page.evaluate(async (api) => {
    const { session } = await chrome.storage.local.get('session');
    const headers = { authorization: `Bearer ${(session as { accessToken: string }).accessToken}` };
    const { profiles } = (await (await fetch(`${api}/profiles`, { headers })).json()) as {
      profiles: { id: string }[];
    };
    await fetch(`${api}/profiles/${profiles[0]!.id}`, { method: 'DELETE', headers });
  }, `http://localhost:${E2E_PORT}`);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Your profiles' })).toBeVisible();
  await page.getByRole('button', { name: 'Jobs', exact: true }).click();
  await expect(page.getByText('No profile yet')).toBeVisible();
  await page.getByRole('button', { name: 'Add a profile' }).click();
  await expect(page.getByRole('heading', { name: 'Your profiles' })).toBeVisible();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('button', { name: 'Sign in with Google' })).toBeVisible();
});
